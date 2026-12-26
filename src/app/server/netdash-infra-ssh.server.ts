import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import {
  computeSshKeyFingerprint,
  formatKnownHostTarget,
  revealInfraSecret,
  validateSshHostAddress,
  validateSshPort,
  type StoredInfraHostRecord,
} from '@/app/server/netdash-infra-config.server';

import type {
  DockerActionType,
  HostKeyScanResult,
  ScannedHostKeyItem,
} from '@/app/types/netdash-infra.type';

/**
 * 受控基础设施命令执行层（系统 ssh + 本机只读脚本）。
 *
 * 安全红线：
 * 1. 严禁接收任意命令字符串；所有远端命令均为本模块内置常量脚本或受限枚举动作；
 * 2. SSH 强制启用 BatchMode=yes 与 StrictHostKeyChecking=yes，仅信任该主机已固定的 knownHostKey；
 * 3. 托管私钥仅在单次调用期间写入 0600 临时文件，finally 无条件清理，绝不打印或返回浏览器；
 * 4. 容器 ID、tail、since、动作类型均经严格白名单正则校验后才允许调用。
 */

const execFileAsync = promisify(execFile);

const SSH_BIN = existsSync('/usr/bin/ssh') ? '/usr/bin/ssh' : 'ssh';
const SSH_KEYSCAN_BIN = existsSync('/usr/bin/ssh-keyscan') ? '/usr/bin/ssh-keyscan' : 'ssh-keyscan';
const SH_BIN = existsSync('/bin/sh') ? '/bin/sh' : 'sh';
const DOCKER_BIN = existsSync('/usr/bin/docker')
  ? '/usr/bin/docker'
  : existsSync('/usr/local/bin/docker')
    ? '/usr/local/bin/docker'
    : 'docker';

const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const MAX_LOGS_BYTES = 256 * 1024;

export const DOCKER_CONTAINER_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
export const DOCKER_SINCE_PATTERN = /^[0-9]{1,4}[smhd]$/;
const ALLOWED_DOCKER_ACTIONS = new Set<DockerActionType>(['start', 'stop', 'restart']);
const ALLOWED_SCAN_KEY_TYPES = new Set([
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'ssh-rsa',
]);

export function assertValidContainerId(raw: string): string {
  const id = raw.trim();
  if (!DOCKER_CONTAINER_ID_PATTERN.test(id)) {
    throw new Error('容器标识格式无效');
  }
  return id;
}

export function assertValidDockerAction(raw: string): DockerActionType {
  if (!ALLOWED_DOCKER_ACTIONS.has(raw as DockerActionType)) {
    throw new Error('仅允许执行启动、停止或重启容器操作');
  }
  return raw as DockerActionType;
}

export function clampLogTail(raw: unknown, max = 500, fallback = 100): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(num)));
}

export function sanitizeLogSince(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!DOCKER_SINCE_PATTERN.test(trimmed)) {
    throw new Error('日志时间范围格式无效（仅支持如 15m / 1h / 24h）');
  }
  return trimmed;
}

/* ---------- 固定受控采集脚本（全部只读） ---------- */

const PROBE_SCRIPT = `
set +e
echo "===HOMEOPS_BEGIN:UNAME==="
uname -s 2>/dev/null
uname -r 2>/dev/null
uname -m 2>/dev/null
hostname 2>/dev/null
echo "===HOMEOPS_END:UNAME==="
echo "===HOMEOPS_BEGIN:OS==="
if [ -r /etc/os-release ]; then cat /etc/os-release 2>/dev/null; elif command -v sw_vers >/dev/null 2>&1; then sw_vers 2>/dev/null; fi
[ -f /etc/trim_version ] && echo "FNOS_TRIM_VERSION=$(cat /etc/trim_version 2>/dev/null)"
[ -d /usr/trim ] && echo "FNOS_USR_TRIM=1"
echo "===HOMEOPS_END:OS==="
echo "===HOMEOPS_BEGIN:DOCKER==="
if command -v docker >/dev/null 2>&1; then echo "installed"; else echo "missing"; fi
echo "===HOMEOPS_END:DOCKER==="
`;

const METRICS_SCRIPT = `
set +e
export LC_ALL=C
SYS=$(uname -s 2>/dev/null || echo Linux)
echo "===HOMEOPS_BEGIN:META==="
echo "SYS=$SYS"
echo "HOSTNAME=$(hostname 2>/dev/null)"
echo "KERNEL=$(uname -r 2>/dev/null)"
echo "ARCH=$(uname -m 2>/dev/null)"
echo "===HOMEOPS_END:META==="

echo "===HOMEOPS_BEGIN:OS==="
if [ "$SYS" = "Darwin" ]; then
  echo "PRETTY_NAME=$(sw_vers -productName 2>/dev/null) $(sw_vers -productVersion 2>/dev/null)"
elif [ -r /etc/os-release ]; then
  cat /etc/os-release 2>/dev/null
fi
echo "===HOMEOPS_END:OS==="

if [ "$SYS" = "Darwin" ]; then
  echo "===HOMEOPS_BEGIN:UPTIME==="
  sysctl -n kern.boottime 2>/dev/null
  date +%s 2>/dev/null
  echo "===HOMEOPS_END:UPTIME==="
  echo "===HOMEOPS_BEGIN:CPU_INFO==="
  echo "CORES=$(sysctl -n hw.ncpu 2>/dev/null)"
  echo "MODEL=$(sysctl -n machdep.cpu.brand_string 2>/dev/null)"
  echo "===HOMEOPS_END:CPU_INFO==="
  echo "===HOMEOPS_BEGIN:LOAD==="
  sysctl -n vm.loadavg 2>/dev/null
  echo "===HOMEOPS_END:LOAD==="
  echo "===HOMEOPS_BEGIN:MAC_TOP==="
  top -l 2 -n 0 -s 1 -c d 2>/dev/null | grep -E '^(CPU usage|Networks|Disks):' | tail -n 3
  echo "===HOMEOPS_END:MAC_TOP==="
  echo "===HOMEOPS_BEGIN:MAC_MEM==="
  echo "MEMSIZE=$(sysctl -n hw.memsize 2>/dev/null)"
  echo "SWAP=$(sysctl -n vm.swapusage 2>/dev/null)"
  vm_stat 2>/dev/null
  echo "===HOMEOPS_END:MAC_MEM==="
  echo "===HOMEOPS_BEGIN:DF==="
  df -Pk 2>/dev/null | awk 'NR==1 || $NF=="/" || $NF=="/System/Volumes/Data" || index($6, "/Volumes/")==1'
  echo "===HOMEOPS_END:DF==="
else
  echo "===HOMEOPS_BEGIN:UPTIME==="
  cat /proc/uptime 2>/dev/null
  echo "===HOMEOPS_END:UPTIME==="
  echo "===HOMEOPS_BEGIN:CPU_INFO==="
  CORES=$(nproc 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null || echo "")
  MODEL=$(grep -m 1 -E '^(model name|Hardware|Model)[[:space:]]*:' /proc/cpuinfo 2>/dev/null | sed 's/^[^:]*:[[:space:]]*//')
  echo "CORES=$CORES"
  echo "MODEL=$MODEL"
  echo "===HOMEOPS_END:CPU_INFO==="
  echo "===HOMEOPS_BEGIN:CPU_STAT_1==="
  head -n 1 /proc/stat 2>/dev/null
  cat /proc/uptime 2>/dev/null
  echo "===HOMEOPS_END:CPU_STAT_1==="
  echo "===HOMEOPS_BEGIN:NET_DEV_1==="
  cat /proc/net/dev 2>/dev/null
  echo "===HOMEOPS_END:NET_DEV_1==="
  echo "===HOMEOPS_BEGIN:DISKSTATS_1==="
  cat /proc/diskstats 2>/dev/null
  echo "===HOMEOPS_END:DISKSTATS_1==="
  sleep 0.25 2>/dev/null || sleep 1
  echo "===HOMEOPS_BEGIN:CPU_STAT_2==="
  head -n 1 /proc/stat 2>/dev/null
  cat /proc/uptime 2>/dev/null
  echo "===HOMEOPS_END:CPU_STAT_2==="
  echo "===HOMEOPS_BEGIN:NET_DEV_2==="
  cat /proc/net/dev 2>/dev/null
  echo "===HOMEOPS_END:NET_DEV_2==="
  echo "===HOMEOPS_BEGIN:DISKSTATS_2==="
  cat /proc/diskstats 2>/dev/null
  echo "===HOMEOPS_END:DISKSTATS_2==="
  echo "===HOMEOPS_BEGIN:MEM==="
  cat /proc/meminfo 2>/dev/null
  echo "===HOMEOPS_END:MEM==="
  echo "===HOMEOPS_BEGIN:LOAD==="
  cat /proc/loadavg 2>/dev/null
  echo "===HOMEOPS_END:LOAD==="
  echo "===HOMEOPS_BEGIN:TEMPS==="
  for h in /sys/class/hwmon/hwmon*; do
    [ -d "$h" ] || continue
    name=$(cat "$h/name" 2>/dev/null || echo hwmon)
    for t in "$h"/temp*_input; do
      [ -r "$t" ] || continue
      base=\${t%_input}
      val=$(cat "$t" 2>/dev/null)
      lbl=$(cat "\${base}_label" 2>/dev/null || basename "$base")
      hi=$(cat "\${base}_max" 2>/dev/null || cat "\${base}_crit" 2>/dev/null || echo "")
      [ -n "$val" ] && printf '%s\t%s\t%s\t%s\n' "$name" "$lbl" "$val" "$hi"
    done
  done
  for z in /sys/class/thermal/thermal_zone*; do
    [ -d "$z" ] || continue
    tp=$(cat "$z/type" 2>/dev/null || basename "$z")
    val=$(cat "$z/temp" 2>/dev/null)
    [ -n "$val" ] && printf 'thermal\t%s\t%s\t\n' "$tp" "$val"
  done
  echo "===HOMEOPS_END:TEMPS==="
  echo "===HOMEOPS_BEGIN:DF==="
  df -PT -B1 2>/dev/null || df -Pk 2>/dev/null
  echo "===HOMEOPS_END:DF==="
fi
`;

function buildDockerOverviewScript(useSudo: boolean): string {
  const prefix = useSudo ? 'sudo -n docker' : 'docker';
  return `
set +e
echo "===HOMEOPS_BEGIN:DOCKER_INFO==="
${prefix} info --format '{{json .}}' 2>&1
INFO_RC=$?
echo ""
echo "===HOMEOPS_END:DOCKER_INFO==="
echo "===HOMEOPS_BEGIN:DOCKER_INFO_RC==="
echo "$INFO_RC"
echo "===HOMEOPS_END:DOCKER_INFO_RC==="
if [ "$INFO_RC" -ne 0 ]; then exit 0; fi
echo "===HOMEOPS_BEGIN:DOCKER_PS==="
${prefix} ps -a --no-trunc --format '{{json .}}' 2>/dev/null
echo "===HOMEOPS_END:DOCKER_PS==="
echo "===HOMEOPS_BEGIN:DOCKER_STATS==="
RUNNING=$(${prefix} ps -q 2>/dev/null)
if [ -n "$RUNNING" ]; then
  if command -v timeout >/dev/null 2>&1; then
    timeout -k 1 5 ${prefix} stats --no-stream --no-trunc --format '{{json .}}' 2>/dev/null
  else
    ${prefix} stats --no-stream --no-trunc --format '{{json .}}' 2>/dev/null
  fi
fi
echo "===HOMEOPS_END:DOCKER_STATS==="
echo "===HOMEOPS_BEGIN:DOCKER_IMAGES==="
${prefix} images --no-trunc --format '{{json .}}' 2>/dev/null
echo "===HOMEOPS_END:DOCKER_IMAGES==="
`;
}

function buildDriveReadOnlyScript(useSudoSmart: boolean): string {
  const smartPrefix = useSudoSmart ? 'sudo -n smartctl' : 'smartctl';
  return `
set +e
export PATH="/usr/sbin:/sbin:$PATH"
SYS=$(uname -s 2>/dev/null || echo Linux)
echo "===HOMEOPS_BEGIN:OS==="
echo "SYS=$SYS"
if [ -r /etc/os-release ]; then cat /etc/os-release 2>/dev/null; fi
[ -f /etc/trim_version ] && echo "FNOS_TRIM_VERSION=$(cat /etc/trim_version 2>/dev/null)"
[ -d /usr/trim ] && echo "FNOS_USR_TRIM=1"
ls -d /vol[0-9]* 2>/dev/null | sed 's/^/FNOS_VOL=/'
echo "===HOMEOPS_END:OS==="

echo "===HOMEOPS_BEGIN:DF==="
df -PT -B1 2>/dev/null || df -Pk 2>/dev/null
echo "===HOMEOPS_END:DF==="

if [ "$SYS" != "Linux" ]; then
  echo "===HOMEOPS_BEGIN:NON_LINUX==="
  echo "NON_LINUX_SYS=$SYS"
  echo "===HOMEOPS_END:NON_LINUX==="
  exit 0
fi

echo "===HOMEOPS_BEGIN:LSBLK==="
lsblk -J -b -o NAME,KNAME,PATH,TYPE,SIZE,MODEL,SERIAL,VENDOR,TRAN,ROTA,MOUNTPOINT,FSTYPE,STATE,HOTPLUG,PKNAME 2>/dev/null
echo "===HOMEOPS_END:LSBLK==="

echo "===HOMEOPS_BEGIN:MDSTAT==="
cat /proc/mdstat 2>/dev/null
echo "===HOMEOPS_END:MDSTAT==="

echo "===HOMEOPS_BEGIN:ZPOOL==="
if command -v zpool >/dev/null 2>&1; then
  zpool list -Hp -o name,size,alloc,free,cap,health 2>/dev/null
fi
echo "===HOMEOPS_END:ZPOOL==="

echo "===HOMEOPS_BEGIN:BTRFS==="
if command -v btrfs >/dev/null 2>&1; then
  btrfs filesystem show 2>/dev/null
fi
echo "===HOMEOPS_END:BTRFS==="

echo "===HOMEOPS_BEGIN:DISKSTATS_1==="
cat /proc/uptime 2>/dev/null
cat /proc/diskstats 2>/dev/null
echo "===HOMEOPS_END:DISKSTATS_1==="
sleep 0.25 2>/dev/null || sleep 1
echo "===HOMEOPS_BEGIN:DISKSTATS_2==="
cat /proc/uptime 2>/dev/null
cat /proc/diskstats 2>/dev/null
echo "===HOMEOPS_END:DISKSTATS_2==="

echo "===HOMEOPS_BEGIN:SYSFS_TEMPS==="
for b in /sys/block/*; do
  [ -d "$b" ] || continue
  d=$(basename "$b")
  case "$d" in loop*|ram*|zram*|sr*|dm-*|md*|fd*) continue ;; esac
  for t in "$b"/device/hwmon/hwmon*/temp*_input "$b"/device/device/hwmon/hwmon*/temp*_input; do
    [ -r "$t" ] || continue
    v=$(cat "$t" 2>/dev/null)
    [ -n "$v" ] && printf '%s\t%s\n' "$d" "$v" && break
  done
done
for nv in /sys/class/nvme/nvme*; do
  [ -d "$nv" ] || continue
  n=$(basename "$nv")
  for t in "$nv"/hwmon*/temp1_input; do
    [ -r "$t" ] || continue
    v=$(cat "$t" 2>/dev/null)
    [ -n "$v" ] && printf '%sn1\t%s\n' "$n" "$v" && break
  done
done
echo "===HOMEOPS_END:SYSFS_TEMPS==="

echo "===HOMEOPS_BEGIN:SMART==="
if command -v smartctl >/dev/null 2>&1; then
  echo "SMARTCTL_AVAILABLE=1"
  COUNT=0
  for b in /sys/block/*; do
    [ -d "$b" ] || continue
    d=$(basename "$b")
    case "$d" in loop*|ram*|zram*|sr*|dm-*|md*|fd*) continue ;; esac
    COUNT=$((COUNT + 1))
    [ "$COUNT" -gt 16 ] && break
    echo "===SMART_DISK:$d==="
    if command -v timeout >/dev/null 2>&1; then
      timeout 3 ${smartPrefix} -H -A -i -j "/dev/$d" 2>/dev/null
    else
      ${smartPrefix} -H -A -i -j "/dev/$d" 2>/dev/null
    fi
    echo ""
  done
else
  echo "SMARTCTL_AVAILABLE=0"
fi
echo "===HOMEOPS_END:SMART==="
`;
}

/* ---------- 底层受控进程执行 ---------- */

interface CommandExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

function sanitizeSshError(stderr: string, exitCode: number | null, fallback: string): string {
  const clean = stderr
    .replace(/\/[^\s]*homeops-ssh-[^\s]*/g, '<temp>')
    .replace(/-----BEGIN[\s\S]*?PRIVATE KEY-----/g, '<redacted>')
    .trim();
  const lower = clean.toLowerCase();
  if (lower.includes('host key verification failed') || lower.includes('remote host identification has changed')) {
    return 'SSH 主机密钥校验失败：远端公钥与已保存指纹不匹配，请重新核对主机密钥';
  }
  if (lower.includes('permission denied')) {
    return 'SSH 认证失败：请检查用户名、私钥权限或目标主机 authorized_keys';
  }
  if (lower.includes('connection refused')) {
    return 'SSH 连接被拒绝：请检查目标主机 IP、SSH 端口及 sshd 服务状态';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'SSH 连接或执行超时：请检查网络连通性与目标主机负载';
  }
  if (lower.includes('could not resolve hostname') || lower.includes('no route to host') || lower.includes('network is unreachable')) {
    return '无法到达目标主机：请检查主机地址、局域网路由或 DNS';
  }
  if (lower.includes('sudo: a password is required')) {
    return '远端需要免密 sudo 权限，请配置 sudoers 或关闭该主机的 sudo 开关';
  }
  if (clean) {
    const firstLine = clean.split(/\r?\n/).find((line) => line.trim()) ?? clean;
    return firstLine.slice(0, 220);
  }
  return exitCode !== null ? `${fallback}（退出码 ${exitCode}）` : fallback;
}

function spawnWithLimits(
  bin: string,
  args: string[],
  options: { stdin?: string; timeoutMs: number; maxBytes?: number },
): Promise<CommandExecResult> {
  const maxBytes = options.maxBytes ?? MAX_STDOUT_BYTES;
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: process.env.NODE_ENV,
    PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: process.env.HOME ?? '',
    SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK ?? '',
    LANG: 'C.UTF-8',
    LC_ALL: 'C',
  };
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxBytes) return;
      const remain = maxBytes - stdoutBytes;
      const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.length;
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= 32_768) return;
      const remain = 32_768 - stderrBytes;
      const slice = chunk.length > remain ? chunk.subarray(0, remain) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.length;
    });

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error('命令执行超时'));
        return;
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode: code,
      });
    });

    child.stdin.on('error', () => {
      // 目标进程提前关闭 stdin 时忽略 EPIPE，交由 close/stderr 处理。
    });
    if (options.stdin !== undefined) {
      child.stdin.end(options.stdin);
    } else {
      child.stdin.end();
    }
  });
}

async function execViaSsh(
  host: StoredInfraHostRecord,
  remoteCommand: string,
  options: { stdin?: string; timeoutMs: number; maxBytes?: number; allowNonZero?: boolean },
): Promise<CommandExecResult> {
  if (host.transport !== 'ssh') {
    throw new Error('该主机不是 SSH 传输类型');
  }
  if (!host.knownHostKey.trim()) {
    throw new Error('缺少 SSH 主机公钥，拒绝建立未校验主机密钥的连接');
  }

  const tempDir = await mkdtemp(join(tmpdir(), 'homeops-ssh-'));
  try {
    await chmod(tempDir, 0o700);
    const knownHostsPath = join(tempDir, 'known_hosts');
    await writeFile(knownHostsPath, `${host.knownHostKey.trim()}\n`, { mode: 0o600 });

    const args: string[] = [
      '-F', '/dev/null',
      '-T',
      '-p', String(host.sshPort),
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=yes',
      '-o', `UserKnownHostsFile=${knownHostsPath}`,
      '-o', 'GlobalKnownHostsFile=/dev/null',
      '-o', 'ConnectTimeout=8',
      '-o', 'ServerAliveInterval=5',
      '-o', 'ServerAliveCountMax=2',
      '-o', 'ControlMaster=no',
      '-o', 'LogLevel=ERROR',
    ];

    if (options.stdin === undefined) {
      args.push('-n');
    }

    if (host.sshAuthType === 'key-inline') {
      const privateKey = revealInfraSecret(host.encryptedPrivateKey);
      if (!privateKey) {
        throw new Error('无法解密托管 SSH 私钥，请检查服务端 CONFIG_ENCRYPTION_KEY 配置');
      }
      const keyPath = join(tempDir, 'id_key');
      await writeFile(keyPath, privateKey, { mode: 0o600 });
      args.push('-i', keyPath, '-o', 'IdentitiesOnly=yes');
    } else if (host.sshAuthType === 'key-file') {
      if (!host.sshKeyPath) throw new Error('未配置服务端 SSH 私钥文件路径');
      if (!existsSync(host.sshKeyPath)) {
        throw new Error('HomeOps 运行环境无法访问配置的 SSH 私钥文件，请检查服务端路径或容器挂载');
      }
      args.push('-i', host.sshKeyPath, '-o', 'IdentitiesOnly=yes');
    }

    args.push('--', `${host.sshUser}@${host.sshHost}`, remoteCommand);

    const result = await spawnWithLimits(SSH_BIN, args, {
      stdin: options.stdin,
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxBytes,
    });

    if (!options.allowNonZero && result.exitCode !== 0) {
      throw new Error(sanitizeSshError(result.stderr, result.exitCode, 'SSH 执行失败'));
    }
    return result;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** 多个实例共享配置时，绑定 IP 的本机任务只在持有该地址的实例执行。 */
function isLocalTarget(host: StoredInfraHostRecord): boolean {
  if (host.transport !== 'local') return false;
  const address = host.serviceHostTag.trim();
  const family = isIP(address);
  if (!family) return true;
  const target = new BlockList();
  target.addAddress(address, family === 6 ? 'ipv6' : 'ipv4');
  for (const entries of Object.values(networkInterfaces())) {
    if (entries?.some((entry) => target.check(entry.address, entry.family === 'IPv6' ? 'ipv6' : 'ipv4'))) {
      return true;
    }
  }
  throw new Error('关联的主机 IP 与当前 HomeOps 实例不匹配，已停止本机操作。跨主机请改用 SSH 接入');
}

async function execControlledScript(
  host: StoredInfraHostRecord,
  script: string,
  timeoutMs: number,
): Promise<string> {
  if (isLocalTarget(host)) {
    const result = await spawnWithLimits(SH_BIN, ['-s'], { stdin: script, timeoutMs });
    if (result.exitCode !== 0 && !result.stdout.trim()) {
      throw new Error(sanitizeSshError(result.stderr, result.exitCode, '本机采集脚本执行失败'));
    }
    return result.stdout;
  }
  const result = await execViaSsh(host, 'sh -s', { stdin: script, timeoutMs });
  return result.stdout;
}

/* ---------- 公开的受控操作入口 ---------- */

/** 使用系统 ssh-keyscan 读取远端主机公钥并计算 OpenSSH SHA256 指纹，供管理员核对固定。 */
export async function scanSshHostKey(rawHost: string, rawPort: unknown): Promise<HostKeyScanResult> {
  const host = validateSshHostAddress(rawHost);
  const port = validateSshPort(rawPort);
  let stdout = '';
  try {
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH ?? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      LANG: 'C.UTF-8',
      LC_ALL: 'C',
    };
    const result = await execFileAsync(
      SSH_KEYSCAN_BIN,
      ['-T', '5', '-p', String(port), '-t', 'ed25519,ecdsa,rsa', '--', host],
      { timeout: 8_000, maxBuffer: 64 * 1024, env },
    );
    stdout = result.stdout;
  } catch (error) {
    const message = error instanceof Error ? error.message : '扫描失败';
    throw new Error(`无法获取 ${host}:${port} 的 SSH 主机密钥（${message.slice(0, 120)}）`);
  }

  const target = formatKnownHostTarget(host, port);
  const keys: ScannedHostKeyItem[] = [];
  const seen = new Set<string>();

  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const keyType = parts[1];
    const blob = parts[2];
    if (!ALLOWED_SCAN_KEY_TYPES.has(keyType)) continue;
    const dedupe = `${keyType}:${blob}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    keys.push({
      keyType,
      publicKey: blob,
      fingerprint: computeSshKeyFingerprint(blob),
      knownHostLine: `${target} ${keyType} ${blob}`,
    });
  }

  if (keys.length === 0) {
    throw new Error(`未从 ${host}:${port} 扫描到支持的 SSH 主机公钥，请检查网络与端口`);
  }

  const preferred = keys.find((item) => item.keyType === 'ssh-ed25519')
    ?? keys.find((item) => item.keyType.startsWith('ecdsa-'))
    ?? keys[0];

  return {
    host,
    port,
    keys,
    combinedKnownHosts: keys.map((item) => item.knownHostLine).join('\n'),
    primaryFingerprint: preferred.fingerprint,
    scannedAt: Date.now(),
  };
}

export async function runControlledProbe(host: StoredInfraHostRecord): Promise<string> {
  return execControlledScript(host, PROBE_SCRIPT, 12_000);
}

export async function runControlledMetricsScript(host: StoredInfraHostRecord): Promise<string> {
  return execControlledScript(host, METRICS_SCRIPT, 15_000);
}

export async function runControlledDockerOverviewScript(host: StoredInfraHostRecord): Promise<string> {
  return execControlledScript(host, buildDockerOverviewScript(host.sudoDocker), 18_000);
}

export async function runControlledDockerInspect(
  host: StoredInfraHostRecord,
  rawContainerId: string,
): Promise<string> {
  const containerId = assertValidContainerId(rawContainerId);
  if (isLocalTarget(host)) {
    const args = host.sudoDocker ? ['-n', 'docker', 'inspect', '--', containerId] : ['inspect', '--', containerId];
    const bin = host.sudoDocker ? 'sudo' : DOCKER_BIN;
    const res = await spawnWithLimits(bin, args, { timeoutMs: 12_000 });
    if (res.exitCode !== 0) {
      throw new Error(sanitizeSshError(res.stderr, res.exitCode, '读取容器详情失败'));
    }
    return res.stdout;
  }
  const cmd = host.sudoDocker
    ? `sudo -n docker inspect -- ${containerId}`
    : `docker inspect -- ${containerId}`;
  const res = await execViaSsh(host, cmd, { timeoutMs: 12_000 });
  return res.stdout;
}

export async function runControlledDockerLogs(
  host: StoredInfraHostRecord,
  rawContainerId: string,
  rawTail: unknown,
  rawSince?: unknown,
): Promise<{ output: string; truncated: boolean }> {
  const containerId = assertValidContainerId(rawContainerId);
  const tail = clampLogTail(rawTail, 500, 100);
  const since = sanitizeLogSince(rawSince);

  if (isLocalTarget(host)) {
    const dockerArgs = ['logs', '--timestamps', '--tail', String(tail)];
    if (since) dockerArgs.push('--since', since);
    dockerArgs.push('--', containerId);
    const bin = host.sudoDocker ? 'sudo' : DOCKER_BIN;
    const args = host.sudoDocker ? ['-n', 'docker', ...dockerArgs] : dockerArgs;
    const res = await spawnWithLimits(bin, args, { timeoutMs: 15_000, maxBytes: MAX_LOGS_BYTES });
    if (res.exitCode !== 0 && !res.stdout && !res.stderr) {
      throw new Error('读取容器日志失败');
    }
    // docker logs 会把容器 stderr 打到 stderr，两者合并按原顺序展示。
    const combined = [res.stdout, res.stderr].filter(Boolean).join('\n');
    return { output: combined, truncated: Buffer.byteLength(combined, 'utf8') >= MAX_LOGS_BYTES - 16 };
  }

  const sinceFlag = since ? ` --since ${since}` : '';
  const prefix = host.sudoDocker ? 'sudo -n docker' : 'docker';
  const cmd = `${prefix} logs --timestamps --tail ${tail}${sinceFlag} -- ${containerId} 2>&1`;
  const res = await execViaSsh(host, cmd, {
    timeoutMs: 15_000,
    maxBytes: MAX_LOGS_BYTES,
    allowNonZero: true,
  });
  if (res.exitCode !== 0 && !res.stdout.trim()) {
    throw new Error(sanitizeSshError(res.stderr, res.exitCode, '读取容器日志失败'));
  }
  return {
    output: res.stdout,
    truncated: Buffer.byteLength(res.stdout, 'utf8') >= MAX_LOGS_BYTES - 16,
  };
}

export async function runControlledDockerAction(
  host: StoredInfraHostRecord,
  rawContainerId: string,
  rawAction: string,
): Promise<string> {
  const containerId = assertValidContainerId(rawContainerId);
  const action = assertValidDockerAction(rawAction);

  if (isLocalTarget(host)) {
    const bin = host.sudoDocker ? 'sudo' : DOCKER_BIN;
    const args = host.sudoDocker ? ['-n', 'docker', action, '--', containerId] : [action, '--', containerId];
    const res = await spawnWithLimits(bin, args, { timeoutMs: 30_000 });
    if (res.exitCode !== 0) {
      throw new Error(sanitizeSshError(res.stderr, res.exitCode, `容器 ${action} 操作失败`));
    }
    return res.stdout.trim();
  }

  const prefix = host.sudoDocker ? 'sudo -n docker' : 'docker';
  const cmd = `${prefix} ${action} -- ${containerId}`;
  const res = await execViaSsh(host, cmd, { timeoutMs: 30_000 });
  return res.stdout.trim();
}

export async function runControlledDriveScript(host: StoredInfraHostRecord): Promise<string> {
  return execControlledScript(host, buildDriveReadOnlyScript(host.sudoSmart), 25_000);
}
