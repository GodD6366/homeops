import type {
  DockerContainerDetail,
  DockerContainerSummary,
  DockerEngineInfo,
  DockerImageSummary,
  DockerMountInfo,
  DockerPortBinding,
  DriveHostSnapshot,
  HostFilesystemUsage,
  HostMetricsSnapshot,
  HostNetworkInterfaceRate,
  HostTemperatureSensor,
  InfraHostRole,
  InfraTransport,
  StorageDiskHealth,
  StorageDiskInfo,
  StorageDiskPartition,
  StoragePoolInfo,
} from '@/app/types/netdash-infra.type';

/**
 * 多主机服务器指标、Docker 与飞牛/Linux 只读存储输出解析器（纯函数模块）。
 */

const IGNORED_FS_TYPES = new Set([
  'tmpfs', 'devtmpfs', 'overlay', 'squashfs', 'proc', 'sysfs', 'cgroup', 'cgroup2',
  'nsfs', 'autofs', 'mqueue', 'hugetlbfs', 'debugfs', 'tracefs', 'securityfs', 'pstore',
  'configfs', 'fusectl', 'efivarfs', 'devpts', 'fuse.lxcfs', 'rpc_pipefs', 'devfs',
]);

const SAFE_LABEL_PREFIXES = [
  'com.docker.compose.',
  'com.docker.swarm.',
  'org.opencontainers.image.',
];
const SAFE_LABEL_KEYS = new Set(['maintainer', 'version', 'description', 'homepage']);

const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toNum(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toStr(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function extractFramedSection(output: string, name: string): string {
  const startMarker = `===HOMEOPS_BEGIN:${name}===`;
  const endMarker = `===HOMEOPS_END:${name}===`;
  const startIdx = output.indexOf(startMarker);
  if (startIdx === -1) return '';
  const bodyStart = startIdx + startMarker.length;
  const endIdx = output.indexOf(endMarker, bodyStart);
  if (endIdx === -1) return output.slice(bodyStart).trim();
  return output.slice(bodyStart, endIdx).trim();
}

function parseKeyValueLines(block: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim().replace(/^"(.*)"$/, '$1');
    if (key) result[key] = val;
  }
  return result;
}

export function parseProbeOutput(output: string): {
  hostname: string | null;
  os: string | null;
  dockerAvailable: boolean;
  isFnOs: boolean;
} {
  const unameLines = extractFramedSection(output, 'UNAME').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const osBlock = extractFramedSection(output, 'OS');
  const osKv = parseKeyValueLines(osBlock);
  const dockerBlock = extractFramedSection(output, 'DOCKER');
  const hostname = unameLines[3] || null;
  const os = osKv.PRETTY_NAME
    || (osKv.ProductName ? `${osKv.ProductName} ${osKv.ProductVersion ?? ''}`.trim() : null)
    || (unameLines[0] ? `${unameLines[0]} ${unameLines[1] ?? ''}`.trim() : null);
  const isFnOs = Boolean(
    osKv.FNOS_TRIM_VERSION
    || osKv.FNOS_USR_TRIM === '1'
    || /fnos|trim|飞牛/i.test(osBlock),
  );
  return {
    hostname,
    os,
    dockerAvailable: dockerBlock.includes('installed'),
    isFnOs,
  };
}

/* ---------- 1. 服务器监控解析 ---------- */

function parseProcStatCpu(line: string): { total: number; idle: number } | null {
  const parts = line.trim().split(/\s+/);
  if (parts[0] !== 'cpu' || parts.length < 5) return null;
  const nums = parts.slice(1).map((item) => Number(item));
  if (nums.some((item) => !Number.isFinite(item))) return null;
  const idle = (nums[3] ?? 0) + (nums[4] ?? 0);
  const total = nums.reduce((sum, item) => sum + item, 0);
  return { total, idle };
}

function parseNetDev(block: string): Map<string, { rx: number; tx: number }> {
  const map = new Map<string, { rx: number; tx: number }>();
  for (const line of block.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim();
    if (!name || name === 'lo' || /^(veth|docker|br-|virbr|cni|flannel|cali)/.test(name)) continue;
    const cols = line.slice(colon + 1).trim().split(/\s+/);
    if (cols.length < 10) continue;
    const rx = Number(cols[0]);
    const tx = Number(cols[8]);
    if (Number.isFinite(rx) && Number.isFinite(tx)) {
      map.set(name, { rx, tx });
    }
  }
  return map;
}

function parseDfOutput(block: string): HostFilesystemUsage[] {
  const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const header = lines[0];
  const hasTypeCol = /\bType\b/i.test(header);
  const isKilobytes = /1024-blocks|512-blocks/i.test(header);
  const scale = /512-blocks/i.test(header) ? 512 : isKilobytes ? 1024 : 1;

  const seenMounts = new Set<string>();
  const rows: HostFilesystemUsage[] = [];
  for (const line of lines.slice(1)) {
    const parts = line.split(/\s+/);
    if (hasTypeCol && parts.length >= 7) {
      const device = parts[0];
      const fsType = parts[1];
      const total = Number(parts[2]) * scale;
      const used = Number(parts[3]) * scale;
      const avail = Number(parts[4]) * scale;
      const mount = parts.slice(6).join(' ');
      if (IGNORED_FS_TYPES.has(fsType) || !Number.isFinite(total) || total <= 0) continue;
      if (mount.startsWith('/snap/') || mount.startsWith('/run/') || mount.startsWith('/sys/') || mount.startsWith('/proc/')) continue;
      if (seenMounts.has(mount)) continue;
      seenMounts.add(mount);
      const usedPct = total > 0 ? round1((used / total) * 100) : 0;
      rows.push({ mount, device, fsType, totalBytes: total, usedBytes: used, availBytes: avail, usedPct });
    } else if (!hasTypeCol && parts.length >= 6) {
      const device = parts[0];
      const total = Number(parts[1]) * scale;
      const used = Number(parts[2]) * scale;
      const avail = Number(parts[3]) * scale;
      const mount = parts.slice(5).join(' ');
      if (device === 'devfs' || device.startsWith('map ') || mount.startsWith('/System/Volumes/VM')) continue;
      if (!Number.isFinite(total) || total <= 0 || seenMounts.has(mount)) continue;
      seenMounts.add(mount);
      rows.push({
        mount,
        device,
        fsType: 'fs',
        totalBytes: total,
        usedBytes: used,
        availBytes: avail,
        usedPct: total > 0 ? round1((used / total) * 100) : 0,
      });
    }
  }
  return rows.slice(0, 16);
}

function parseTemperatures(block: string): HostTemperatureSensor[] {
  const sensors: HostTemperatureSensor[] = [];
  const seen = new Set<string>();
  for (const line of block.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [source = '', label = '', rawVal = '', rawHigh = ''] = line.split('\t');
    const milli = Number(rawVal);
    if (!Number.isFinite(milli)) continue;
    const tempC = milli > 1000 ? round1(milli / 1000) : round1(milli);
    if (tempC < -20 || tempC > 130) continue;
    const highRaw = Number(rawHigh);
    const highC = rawHigh && Number.isFinite(highRaw) && highRaw > 0
      ? (highRaw > 1000 ? round1(highRaw / 1000) : round1(highRaw))
      : null;
    const cleanSource = source.trim();
    const cleanLabel = label.trim() || '传感器';
    const key = `${cleanSource}:${cleanLabel}:${tempC}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sensors.push({
      sensor: cleanSource,
      label: cleanSource && cleanSource !== 'thermal' ? `${cleanSource} · ${cleanLabel}` : cleanLabel,
      tempC,
      highC: highC && highC <= 140 ? highC : null,
    });
  }
  return sensors.sort((a, b) => b.tempC - a.tempC).slice(0, 12);
}

export function parseHostMetricsOutput(
  output: string,
  meta: {
    hostId: string;
    hostName: string;
    role: InfraHostRole;
    transport: InfraTransport;
    serviceHostTag: string;
    capabilities: HostMetricsSnapshot['capabilities'];
    latencyMs: number;
  },
): HostMetricsSnapshot {
  const metaKv = parseKeyValueLines(extractFramedSection(output, 'META'));
  const osKv = parseKeyValueLines(extractFramedSection(output, 'OS'));
  const cpuInfo = parseKeyValueLines(extractFramedSection(output, 'CPU_INFO'));
  const sys = metaKv.SYS || 'Linux';
  const cores = toNum(cpuInfo.CORES);

  let uptimeSec: number | null = null;
  let cpuUsagePct: number | null = null;
  let load1: number | null = null;
  let load5: number | null = null;
  let load15: number | null = null;
  let totalBytes: number | null = null;
  let usedBytes: number | null = null;
  let availableBytes: number | null = null;
  let swapTotalBytes: number | null = null;
  let swapUsedBytes: number | null = null;
  const interfaces: HostNetworkInterfaceRate[] = [];
  let rxBytesPerSec: number | null = null;
  let txBytesPerSec: number | null = null;
  let diskIo: HostMetricsSnapshot['diskIo'];

  if (sys === 'Darwin') {
    const uptimeBlock = extractFramedSection(output, 'UPTIME');
    const secMatch = /sec\s*=\s*(\d+)/.exec(uptimeBlock);
    const nowLines = uptimeBlock.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const nowSec = Number(nowLines[nowLines.length - 1]);
    if (secMatch && Number.isFinite(nowSec)) {
      uptimeSec = Math.max(0, Math.floor(nowSec - Number(secMatch[1])));
    }
    const loadText = extractFramedSection(output, 'LOAD').replace(/[{}]/g, '').trim();
    const loads = loadText.split(/\s+/).map(Number);
    if (loads.length >= 3 && loads.every(Number.isFinite)) {
      [load1, load5, load15] = [round1(loads[0]), round1(loads[1]), round1(loads[2])];
    }
    const topLine = extractFramedSection(output, 'MAC_TOP');
    // macOS top -c d 的第二次采样是上一秒内传输的字节数。
    const network = /^Networks:.*?\/([\d.]+\w+)\s+in,.*?\/([\d.]+\w+)\s+out/m.exec(topLine);
    if (network) {
      rxBytesPerSec = parseHumanBytes(network[1]);
      txBytesPerSec = parseHumanBytes(network[2]);
    }
    const disk = /^Disks:.*?\/([\d.]+\w+)\s+read,.*?\/([\d.]+\w+)\s+written/m.exec(topLine);
    if (disk) {
      const readBytesPerSec = parseHumanBytes(disk[1]);
      const writeBytesPerSec = parseHumanBytes(disk[2]);
      if (readBytesPerSec !== null && writeBytesPerSec !== null) diskIo = { readBytesPerSec, writeBytesPerSec };
    }
    const idleMatch = /([\d.]+)%\s*idle/i.exec(topLine);
    if (idleMatch) {
      cpuUsagePct = round1(Math.max(0, Math.min(100, 100 - Number(idleMatch[1]))));
    }
    const macMem = extractFramedSection(output, 'MAC_MEM');
    const memKv = parseKeyValueLines(macMem);
    totalBytes = toNum(memKv.MEMSIZE);
    const pageSizeMatch = /page size of (\d+) bytes/i.exec(macMem);
    const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16_384;
    const getPages = (label: string): number => {
      const m = new RegExp(`${label}:\\s*(\\d+)`, 'i').exec(macMem);
      return m ? Number(m[1]) : 0;
    };
    const active = getPages('Pages active');
    const wired = getPages('Pages wired down');
    const compressed = getPages('Pages occupied by compressor');
    if (totalBytes && (active > 0 || wired > 0)) {
      usedBytes = Math.min(totalBytes, (active + wired + compressed) * pageSize);
      availableBytes = Math.max(0, totalBytes - usedBytes);
    }
    const swapTotalMatch = /total\s*=\s*([\d.]+)([KMG])/i.exec(memKv.SWAP ?? '');
    const swapUsedMatch = /used\s*=\s*([\d.]+)([KMG])/i.exec(memKv.SWAP ?? '');
    const unitScale = (u: string) => (u.toUpperCase() === 'G' ? 1024 ** 3 : u.toUpperCase() === 'M' ? 1024 ** 2 : 1024);
    if (swapTotalMatch) swapTotalBytes = Math.round(Number(swapTotalMatch[1]) * unitScale(swapTotalMatch[2]));
    if (swapUsedMatch) swapUsedBytes = Math.round(Number(swapUsedMatch[1]) * unitScale(swapUsedMatch[2]));
  } else {
    const uptimeFirst = extractFramedSection(output, 'UPTIME').split(/\s+/)[0];
    const parsedUp = Number(uptimeFirst);
    if (Number.isFinite(parsedUp)) uptimeSec = Math.floor(parsedUp);

    const stat1Lines = extractFramedSection(output, 'CPU_STAT_1').split(/\r?\n/).filter(Boolean);
    const stat2Lines = extractFramedSection(output, 'CPU_STAT_2').split(/\r?\n/).filter(Boolean);
    const cpu1 = stat1Lines[0] ? parseProcStatCpu(stat1Lines[0]) : null;
    const cpu2 = stat2Lines[0] ? parseProcStatCpu(stat2Lines[0]) : null;
    if (cpu1 && cpu2 && cpu2.total > cpu1.total) {
      const deltaTotal = cpu2.total - cpu1.total;
      const deltaIdle = Math.max(0, cpu2.idle - cpu1.idle);
      cpuUsagePct = round1(Math.max(0, Math.min(100, ((deltaTotal - deltaIdle) / deltaTotal) * 100)));
    }

    const t1 = Number((stat1Lines[1] ?? '').split(/\s+/)[0]);
    const t2 = Number((stat2Lines[1] ?? '').split(/\s+/)[0]);
    const elapsedSec = Number.isFinite(t1) && Number.isFinite(t2) && t2 > t1 ? t2 - t1 : 0.25;
    const net1 = parseNetDev(extractFramedSection(output, 'NET_DEV_1'));
    if (t2 > t1) diskIo = parseHostDiskIo(output, elapsedSec);
    const net2 = parseNetDev(extractFramedSection(output, 'NET_DEV_2'));
    let sumRx = 0;
    let sumTx = 0;
    for (const [name, cur] of net2.entries()) {
      const prev = net1.get(name);
      if (!prev) continue;
      const rxRate = Math.max(0, Math.round((cur.rx - prev.rx) / elapsedSec));
      const txRate = Math.max(0, Math.round((cur.tx - prev.tx) / elapsedSec));
      interfaces.push({ name, rxBytesPerSec: rxRate, txBytesPerSec: txRate });
      sumRx += rxRate;
      sumTx += txRate;
    }
    if (interfaces.length > 0) {
      rxBytesPerSec = sumRx;
      txBytesPerSec = sumTx;
    }

    const memLines = extractFramedSection(output, 'MEM').split(/\r?\n/);
    const memKb: Record<string, number> = {};
    for (const line of memLines) {
      const m = /^(\w+):\s+(\d+)/.exec(line);
      if (m) memKb[m[1]] = Number(m[2]);
    }
    if (memKb.MemTotal) {
      totalBytes = memKb.MemTotal * 1024;
      const availKb = memKb.MemAvailable !== undefined
        ? memKb.MemAvailable
        : (memKb.MemFree ?? 0) + (memKb.Buffers ?? 0) + (memKb.Cached ?? 0);
      availableBytes = availKb * 1024;
      usedBytes = Math.max(0, totalBytes - availableBytes);
    }
    if (memKb.SwapTotal !== undefined) {
      swapTotalBytes = memKb.SwapTotal * 1024;
      swapUsedBytes = Math.max(0, (memKb.SwapTotal - (memKb.SwapFree ?? 0)) * 1024);
    }

    const loads = extractFramedSection(output, 'LOAD').split(/\s+/).slice(0, 3).map(Number);
    if (loads.length === 3 && loads.every(Number.isFinite)) {
      [load1, load5, load15] = [round1(loads[0]), round1(loads[1]), round1(loads[2])];
    }
  }

  const temperatures = parseTemperatures(extractFramedSection(output, 'TEMPS'));
  const filesystems = parseDfOutput(extractFramedSection(output, 'DF'));
  const usedPct = totalBytes && usedBytes !== null ? round1((usedBytes / totalBytes) * 100) : null;

  return {
    hostId: meta.hostId,
    hostName: meta.hostName,
    role: meta.role,
    transport: meta.transport,
    serviceHostTag: meta.serviceHostTag,
    capabilities: { ...meta.capabilities },
    online: true,
    sampledAt: Date.now(),
    latencyMs: meta.latencyMs,
    error: null,
    system: {
      hostname: metaKv.HOSTNAME || meta.hostName,
      os: osKv.PRETTY_NAME || sys,
      kernel: metaKv.KERNEL || '',
      arch: metaKv.ARCH || '',
      uptimeSec,
      cpuModel: cpuInfo.MODEL || '',
    },
    cpu: { usagePct: cpuUsagePct, cores, load1, load5, load15 },
    memory: { totalBytes, usedBytes, availableBytes, usedPct, swapTotalBytes, swapUsedBytes },
    temperatures,
    maxTempC: temperatures.length > 0 ? temperatures[0].tempC : null,
    filesystems,
    diskIo,
    network: { rxBytesPerSec, txBytesPerSec, interfaces: interfaces.slice(0, 8) },
  };
}

/* ---------- 2. Docker 解析 ---------- */

export function parseHumanBytes(raw: string): number | null {
  const text = raw.trim();
  if (!text || text === '--' || text === '0B') return text === '0B' ? 0 : null;
  const match = /^([\d.]+)\s*([a-zA-Z]+)$/.exec(text);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    b: 1,
    kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12,
    kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4,
    k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4,
  };
  const factor = multipliers[unit];
  return factor ? Math.round(num * factor) : null;
}

function parsePercent(raw: string): number | null {
  const num = Number(raw.replace('%', '').trim());
  return Number.isFinite(num) ? round1(num) : null;
}

function parsePairBytes(raw: string): [number | null, number | null] {
  const parts = raw.split('/').map((item) => item.trim());
  if (parts.length !== 2) return [null, null];
  return [parseHumanBytes(parts[0]), parseHumanBytes(parts[1])];
}

export function parseDockerPortsText(raw: string): DockerPortBinding[] {
  if (!raw.trim()) return [];
  const results: DockerPortBinding[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',').map((item) => item.trim()).filter(Boolean)) {
    const arrow = part.indexOf('->');
    if (arrow > 0) {
      const left = part.slice(0, arrow).trim();
      const right = part.slice(arrow + 2).trim();
      const lastColon = left.lastIndexOf(':');
      const hostIp = lastColon >= 0 ? left.slice(0, lastColon).replace(/^\[|\]$/g, '') : '';
      const hostPort = lastColon >= 0 ? left.slice(lastColon + 1) : left;
      const [containerPort = right, protocol = 'tcp'] = right.split('/');
      const key = `${hostIp}:${hostPort}->${containerPort}/${protocol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ hostIp, hostPort, containerPort, protocol, raw: part });
    } else {
      const [containerPort = part, protocol = 'tcp'] = part.split('/');
      const key = `expose:${containerPort}/${protocol}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ hostIp: '', hostPort: '', containerPort, protocol, raw: part });
    }
  }
  return results;
}

function parseLabelsString(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of raw.split(',')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

function detectContainerHealth(status: string): DockerContainerSummary['health'] {
  const lower = status.toLowerCase();
  if (lower.includes('(healthy)')) return 'healthy';
  if (lower.includes('(unhealthy)')) return 'unhealthy';
  if (lower.includes('starting')) return 'starting';
  return 'none';
}

function parseJsonLines(block: string): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  for (const line of block.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (isRecord(parsed)) items.push(parsed);
    } catch {
      // 跳过非 JSON 行
    }
  }
  return items;
}

export function parseDockerOverviewOutput(output: string): {
  error: string | null;
  engine: DockerEngineInfo | null;
  containers: DockerContainerSummary[];
  images: DockerImageSummary[];
} {
  const infoRc = Number(extractFramedSection(output, 'DOCKER_INFO_RC').trim());
  const infoRaw = extractFramedSection(output, 'DOCKER_INFO');
  if (Number.isFinite(infoRc) && infoRc !== 0) {
    const firstLine = infoRaw.split(/\r?\n/).find((line) => line.trim()) ?? 'Docker 守护进程不可访问';
    return {
      error: firstLine.includes('permission denied')
        ? 'Docker 权限不足：请将该 SSH 用户加入 docker 用户组，或在主机配置中开启「Docker 使用 sudo -n」'
        : firstLine.includes('not found')
          ? '目标主机未安装 Docker'
          : firstLine.slice(0, 220),
      engine: null,
      containers: [],
      images: [],
    };
  }

  let engine: DockerEngineInfo | null = null;
  const infoJsonLine = infoRaw.split(/\r?\n/).find((line) => line.trim().startsWith('{'));
  if (infoJsonLine) {
    try {
      const info = JSON.parse(infoJsonLine) as Record<string, unknown>;
      engine = {
        version: toStr(info.ServerVersion),
        os: toStr(info.OperatingSystem),
        arch: toStr(info.Architecture),
        totalContainers: toNum(info.Containers) ?? 0,
        running: toNum(info.ContainersRunning) ?? 0,
        paused: toNum(info.ContainersPaused) ?? 0,
        stopped: toNum(info.ContainersStopped) ?? 0,
        imagesCount: toNum(info.Images) ?? 0,
        memoryTotalBytes: toNum(info.MemTotal),
        cpus: toNum(info.NCPU),
      };
    } catch {
      engine = null;
    }
  }

  const statsRows = parseJsonLines(extractFramedSection(output, 'DOCKER_STATS'));
  const statsById = new Map<string, Record<string, unknown>>();
  for (const row of statsRows) {
    const id = toStr(row.ID);
    const name = toStr(row.Name).replace(/^\//, '');
    if (id) {
      statsById.set(id, row);
      statsById.set(id.slice(0, 12), row);
    }
    if (name) statsById.set(`name:${name}`, row);
  }

  const psRows = parseJsonLines(extractFramedSection(output, 'DOCKER_PS'));
  const containers: DockerContainerSummary[] = psRows.map((row) => {
    const id = toStr(row.ID);
    const shortId = id.slice(0, 12);
    const name = toStr(row.Names).replace(/^\//, '');
    const status = toStr(row.Status);
    const state = toStr(row.State).toLowerCase() || (status.toLowerCase().startsWith('up') ? 'running' : 'exited');
    const labels = parseLabelsString(toStr(row.Labels));
    const stat = statsById.get(id) ?? statsById.get(shortId) ?? statsById.get(`name:${name}`);
    const [memUsedBytes, memLimitBytes] = stat ? parsePairBytes(toStr(stat.MemUsage)) : [null, null];
    const [netRxBytes, netTxBytes] = stat ? parsePairBytes(toStr(stat.NetIO)) : [null, null];
    const [blockReadBytes, blockWriteBytes] = stat ? parsePairBytes(toStr(stat.BlockIO)) : [null, null];

    return {
      id,
      shortId,
      name: name || shortId,
      image: toStr(row.Image),
      state,
      status,
      health: detectContainerHealth(status),
      createdAt: toStr(row.CreatedAt),
      runningFor: toStr(row.RunningFor),
      command: toStr(row.Command).replace(/^"(.*)"$/, '$1'),
      ports: parseDockerPortsText(toStr(row.Ports)),
      mountsSummary: toStr(row.Mounts).split(',').map((item) => item.trim()).filter(Boolean),
      networks: toStr(row.Networks).split(',').map((item) => item.trim()).filter(Boolean),
      composeProject: labels['com.docker.compose.project'] ?? null,
      composeService: labels['com.docker.compose.service'] ?? null,
      cpuPct: stat ? parsePercent(toStr(stat.CPUPerc)) : null,
      memUsedBytes,
      memLimitBytes,
      memPct: stat ? parsePercent(toStr(stat.MemPerc)) : null,
      netRxBytes,
      netTxBytes,
      blockReadBytes,
      blockWriteBytes,
      pids: stat ? toNum(stat.PIDs) : null,
    };
  });

  // 统计镜像使用次数
  const imageRefCounts = new Map<string, number>();
  for (const container of containers) {
    const ref = container.image;
    imageRefCounts.set(ref, (imageRefCounts.get(ref) ?? 0) + 1);
  }

  const imageRows = parseJsonLines(extractFramedSection(output, 'DOCKER_IMAGES'));
  const seenImages = new Set<string>();
  const images: DockerImageSummary[] = [];
  for (const row of imageRows) {
    const id = toStr(row.ID);
    const repository = toStr(row.Repository) || '<none>';
    const tag = toStr(row.Tag) || '<none>';
    const dedupe = `${id}:${repository}:${tag}`;
    if (seenImages.has(dedupe)) continue;
    seenImages.add(dedupe);
    const fullRef = tag === '<none>' ? repository : `${repository}:${tag}`;
    const inUseCount = (imageRefCounts.get(fullRef) ?? 0)
      + (tag === 'latest' ? (imageRefCounts.get(repository) ?? 0) : 0);
    const sizeText = toStr(row.Size);
    images.push({
      id,
      shortId: id.replace(/^sha256:/, '').slice(0, 12),
      repository,
      tag,
      sizeBytes: parseHumanBytes(sizeText),
      sizeText,
      createdAt: toStr(row.CreatedSince) || toStr(row.CreatedAt),
      inUseCount,
    });
  }

  // 运行中的排前面，其次按名称排序
  containers.sort((a, b) => {
    const rankA = a.state === 'running' ? 0 : 1;
    const rankB = b.state === 'running' ? 0 : 1;
    return rankA - rankB || a.name.localeCompare(b.name);
  });

  return { error: null, engine, containers, images };
}

/**
 * 解析 `docker inspect` 输出。
 * 安全约束：严格丢弃 Config.Env（仅保留数量），仅保留白名单内的非敏感 Labels。
 */
export function parseDockerInspectOutput(
  rawJson: string,
  hostId: string,
  hostName: string,
): DockerContainerDetail {
  const parsed = JSON.parse(rawJson);
  const item = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!isRecord(item)) throw new Error('容器详情数据格式无效');

  const config = isRecord(item.Config) ? item.Config : {};
  const stateObj = isRecord(item.State) ? item.State : {};
  const healthObj = isRecord(stateObj.Health) ? stateObj.Health : {};
  const hostConfig = isRecord(item.HostConfig) ? item.HostConfig : {};
  const restartObj = isRecord(hostConfig.RestartPolicy) ? hostConfig.RestartPolicy : {};
  const networkSettings = isRecord(item.NetworkSettings) ? item.NetworkSettings : {};

  const mounts: DockerMountInfo[] = Array.isArray(item.Mounts)
    ? item.Mounts.filter(isRecord).map((m) => ({
      type: toStr(m.Type) || 'bind',
      source: toStr(m.Source) || toStr(m.Name),
      destination: toStr(m.Destination),
      mode: toStr(m.Mode),
      rw: m.RW !== false,
    }))
    : [];

  const ports: DockerPortBinding[] = [];
  if (isRecord(networkSettings.Ports)) {
    for (const [containerPortProto, bindings] of Object.entries(networkSettings.Ports)) {
      const [containerPort = containerPortProto, protocol = 'tcp'] = containerPortProto.split('/');
      if (Array.isArray(bindings) && bindings.length > 0) {
        for (const binding of bindings.filter(isRecord)) {
          const hostIp = toStr(binding.HostIp) || '0.0.0.0';
          const hostPort = toStr(binding.HostPort);
          ports.push({
            hostIp,
            hostPort,
            containerPort,
            protocol,
            raw: `${hostIp}:${hostPort}->${containerPort}/${protocol}`,
          });
        }
      } else {
        ports.push({
          hostIp: '',
          hostPort: '',
          containerPort,
          protocol,
          raw: `${containerPort}/${protocol}`,
        });
      }
    }
  }

  const ipAddresses: Array<{ network: string; ip: string; gateway: string }> = [];
  if (isRecord(networkSettings.Networks)) {
    for (const [network, netObj] of Object.entries(networkSettings.Networks)) {
      if (!isRecord(netObj)) continue;
      ipAddresses.push({
        network,
        ip: toStr(netObj.IPAddress),
        gateway: toStr(netObj.Gateway),
      });
    }
  }

  const safeLabels: Record<string, string> = {};
  if (isRecord(config.Labels)) {
    for (const [key, value] of Object.entries(config.Labels)) {
      if (typeof value !== 'string') continue;
      if (SAFE_LABEL_KEYS.has(key) || SAFE_LABEL_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        safeLabels[key] = value.slice(0, 240);
      }
    }
  }

  const id = toStr(item.Id);
  const envList = Array.isArray(config.Env) ? config.Env : [];
  const startedAt = toStr(stateObj.StartedAt);
  const finishedAt = toStr(stateObj.FinishedAt);

  return {
    hostId,
    hostName,
    id,
    shortId: id.slice(0, 12),
    name: toStr(item.Name).replace(/^\//, ''),
    image: toStr(config.Image),
    imageId: toStr(item.Image).replace(/^sha256:/, '').slice(0, 12),
    state: toStr(stateObj.Status) || 'unknown',
    status: toStr(stateObj.Status) || 'unknown',
    health: toStr(healthObj.Status) || 'none',
    createdAt: toStr(item.Created),
    startedAt: startedAt && !startedAt.startsWith('0001-') ? startedAt : null,
    finishedAt: finishedAt && !finishedAt.startsWith('0001-') ? finishedAt : null,
    restartPolicy: toStr(restartObj.Name) || 'no',
    restartCount: toNum(item.RestartCount) ?? 0,
    networkMode: toStr(hostConfig.NetworkMode) || 'default',
    ipAddresses,
    ports,
    mounts,
    cmd: Array.isArray(config.Cmd) ? config.Cmd.map((entry) => String(entry)) : [],
    entrypoint: Array.isArray(config.Entrypoint) ? config.Entrypoint.map((entry) => String(entry)) : [],
    workingDir: toStr(config.WorkingDir),
    envCount: envList.length,
    labels: safeLabels,
    sampledAt: Date.now(),
  };
}

export function sanitizeLogLines(raw: string, maxLines = 500): string[] {
  const cleaned = raw
    .replace(ANSI_ESCAPE_PATTERN, '')
    .replace(CONTROL_CHAR_PATTERN, '');
  const lines = cleaned.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-maxLines);
}

/* ---------- 3. 飞牛 / Linux 只读存储解析 ---------- */

interface MdRaidEntry {
  mdName: string;
  raidLevel: string;
  members: string[];
  status: StoragePoolInfo['status'];
  statusText: string;
  syncProgressPct: number | null;
}

function parseMdstat(block: string): MdRaidEntry[] {
  const lines = block.split(/\r?\n/);
  const entries: MdRaidEntry[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const header = /^(md\d+)\s*:\s*(\S+)\s+(\S+)\s+(.*)$/.exec(lines[i].trim());
    if (!header) continue;
    const mdName = header[1];
    const activeState = header[2];
    const raidRaw = header[3];
    const membersRaw = header[4];
    const members = membersRaw
      .split(/\s+/)
      .map((token) => token.replace(/\[\d+\](?:\(.\))?$/, ''))
      .filter((token) => /^[a-z0-9]+$/i.test(token));

    const detailLine = lines[i + 1] ?? '';
    const syncLine = lines[i + 2] ?? '';
    const bracketMatch = /\[([U_]+)\]/.exec(detailLine);
    const syncMatch = /(recovery|resync|reshape)\s*=\s*([\d.]+)%/i.exec(`${detailLine} ${syncLine}`);

    let status: StoragePoolInfo['status'] = 'healthy';
    let statusText = '阵列健康';
    let syncProgressPct: number | null = null;

    if (syncMatch) {
      status = 'rebuilding';
      syncProgressPct = round1(Number(syncMatch[2]));
      statusText = `同步/重建中 (${syncProgressPct}%)`;
    } else if (bracketMatch && bracketMatch[1].includes('_')) {
      status = 'degraded';
      statusText = `阵列降级 [${bracketMatch[1]}]`;
    } else if (activeState !== 'active') {
      status = 'degraded';
      statusText = `阵列状态异常 (${activeState})`;
    } else if (bracketMatch) {
      statusText = `阵列健康 [${bracketMatch[1]}]`;
    }

    const raidLevel = /^raid(\d+)$/i.test(raidRaw)
      ? `RAID ${raidRaw.slice(4)}`
      : raidRaw.toUpperCase();

    entries.push({ mdName, raidLevel, members, status, statusText, syncProgressPct });
  }
  return entries;
}

interface DiskStatSample {
  reads: number;
  sectorsRead: number;
  writes: number;
  sectorsWritten: number;
  ioMs: number;
}

function parseDiskStats(block: string): { uptimeSec: number | null; stats: Map<string, DiskStatSample> } {
  const lines = block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const stats = new Map<string, DiskStatSample>();
  let uptimeSec: number | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const parts = lines[i].split(/\s+/);
    if (i === 0 && parts.length === 2 && Number.isFinite(Number(parts[0]))) {
      uptimeSec = Number(parts[0]);
      continue;
    }
    if (parts.length < 13) continue;
    const name = parts[2];
    const reads = Number(parts[3]);
    const sectorsRead = Number(parts[5]);
    const writes = Number(parts[7]);
    const sectorsWritten = Number(parts[9]);
    const ioMs = Number(parts[12]);
    if (name && [reads, sectorsRead, writes, sectorsWritten, ioMs].every(Number.isFinite)) {
      stats.set(name, { reads, sectorsRead, writes, sectorsWritten, ioMs });
    }
  }
  return { uptimeSec, stats };
}

/** 仅累加整盘，避免同时计入分区、软 RAID 和逻辑卷。diskstats 以 512 字节扇区计数。 */
function parseHostDiskIo(output: string, seconds: number): HostMetricsSnapshot['diskIo'] {
  const before = parseDiskStats(extractFramedSection(output, 'DISKSTATS_1')).stats;
  const after = parseDiskStats(extractFramedSection(output, 'DISKSTATS_2')).stats;
  let reads = 0;
  let writes = 0;
  let sampled = false;
  for (const [name, current] of after) {
    if (!/^(?:(?:sd|vd|xvd|hd)[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(name)) continue;
    const previous = before.get(name);
    if (!previous || current.sectorsRead < previous.sectorsRead || current.sectorsWritten < previous.sectorsWritten) continue;
    reads += current.sectorsRead - previous.sectorsRead;
    writes += current.sectorsWritten - previous.sectorsWritten;
    sampled = true;
  }
  return sampled ? {
    readBytesPerSec: Math.round(reads * 512 / seconds),
    writeBytesPerSec: Math.round(writes * 512 / seconds),
  } : undefined;
}

function parseSysfsDiskTemps(block: string): Map<string, number> {
  const map = new Map<string, number>();
  for (const line of block.split(/\r?\n/)) {
    const [disk, rawVal] = line.split('\t');
    if (!disk || !rawVal) continue;
    const num = Number(rawVal.trim());
    if (!Number.isFinite(num)) continue;
    const tempC = num > 1000 ? round1(num / 1000) : round1(num);
    if (tempC >= -10 && tempC <= 120) map.set(disk.trim(), tempC);
  }
  return map;
}

function parseSmartBlocks(block: string): { available: boolean; byDisk: Map<string, Record<string, unknown>> } {
  const available = block.includes('SMARTCTL_AVAILABLE=1');
  const byDisk = new Map<string, Record<string, unknown>>();
  if (!available) return { available: false, byDisk };

  const chunks = block.split(/===SMART_DISK:([a-zA-Z0-9._-]+)===/);
  for (let i = 1; i + 1 < chunks.length; i += 2) {
    const disk = chunks[i].trim();
    const body = chunks[i + 1].trim();
    const jsonStart = body.indexOf('{');
    if (jsonStart === -1) continue;
    try {
      const parsed = JSON.parse(body.slice(jsonStart));
      if (isRecord(parsed)) byDisk.set(disk, parsed);
    } catch {
      // 无权限或设备不支持 SMART 时跳过
    }
  }
  return { available: true, byDisk };
}

function buildDiskHealth(
  diskName: string,
  smartJson: Record<string, unknown> | undefined,
  sysfsTempC: number | null,
): StorageDiskHealth {
  if (smartJson && (smartJson.smart_status || smartJson.nvme_smart_health_information_log || smartJson.ata_smart_attributes)) {
    const smartStatusObj = isRecord(smartJson.smart_status) ? smartJson.smart_status : {};
    const smartPassed = typeof smartStatusObj.passed === 'boolean' ? smartStatusObj.passed : null;

    const tempObj = isRecord(smartJson.temperature) ? smartJson.temperature : {};
    const powerOnObj = isRecord(smartJson.power_on_time) ? smartJson.power_on_time : {};
    const nvmeLog = isRecord(smartJson.nvme_smart_health_information_log)
      ? smartJson.nvme_smart_health_information_log
      : null;

    let tempC = toNum(tempObj.current) ?? (nvmeLog ? toNum(nvmeLog.temperature) : null) ?? sysfsTempC;
    const powerOnHours = toNum(powerOnObj.hours) ?? (nvmeLog ? toNum(nvmeLog.power_on_hours) : null);
    const powerCycles = toNum(smartJson.power_cycle_count) ?? (nvmeLog ? toNum(nvmeLog.power_cycles) : null);
    let wearPct = nvmeLog ? toNum(nvmeLog.percentage_used) : null;
    let reallocatedSectors: number | null = null;
    let pendingSectors: number | null = null;
    let uncorrectableErrors: number | null = nvmeLog ? toNum(nvmeLog.media_errors) : null;
    const nvmeCriticalWarning = nvmeLog ? (toNum(nvmeLog.critical_warning) ?? 0) : 0;

    const ataObj = isRecord(smartJson.ata_smart_attributes) ? smartJson.ata_smart_attributes : null;
    const table = ataObj && Array.isArray(ataObj.table) ? ataObj.table.filter(isRecord) : [];
    for (const attr of table) {
      const id = toNum(attr.id);
      const rawObj = isRecord(attr.raw) ? attr.raw : {};
      const rawVal = toNum(rawObj.value);
      if (id === 5 && rawVal !== null) reallocatedSectors = rawVal;
      if (id === 197 && rawVal !== null) pendingSectors = rawVal;
      if (id === 198 && rawVal !== null) uncorrectableErrors = rawVal;
      if ((id === 194 || id === 190) && tempC === null && rawVal !== null && rawVal > 0 && rawVal < 120) {
        tempC = rawVal;
      }
      if ((id === 231 || id === 233) && wearPct === null) {
        const val = toNum(attr.value);
        if (val !== null && val >= 0 && val <= 100) wearPct = Math.max(0, 100 - val);
      }
    }

    let status: StorageDiskHealth['status'] = 'unknown';
    const reasons: string[] = [];
    if (smartPassed === false || (uncorrectableErrors !== null && uncorrectableErrors > 0) || nvmeCriticalWarning > 0 || (tempC !== null && tempC >= 65)) {
      status = 'critical';
      if (smartPassed === false) reasons.push('SMART 自检未通过');
      if (uncorrectableErrors && uncorrectableErrors > 0) reasons.push(`不可纠正错误 ${uncorrectableErrors}`);
      if (nvmeCriticalWarning > 0) reasons.push('NVMe 严重告警');
      if (tempC !== null && tempC >= 65) reasons.push(`盘温过高 ${tempC}°C`);
    } else if (
      (reallocatedSectors !== null && reallocatedSectors > 0)
      || (pendingSectors !== null && pendingSectors > 0)
      || (tempC !== null && tempC >= 55)
      || (wearPct !== null && wearPct >= 90)
    ) {
      status = 'warning';
      if (reallocatedSectors && reallocatedSectors > 0) reasons.push(`重映射扇区 ${reallocatedSectors}`);
      if (pendingSectors && pendingSectors > 0) reasons.push(`待映射扇区 ${pendingSectors}`);
      if (tempC !== null && tempC >= 55) reasons.push(`温度偏高 ${tempC}°C`);
      if (wearPct !== null && wearPct >= 90) reasons.push(`寿命消耗 ${wearPct}%`);
    } else if (smartPassed === true) {
      status = 'healthy';
      reasons.push('SMART 健康');
    } else {
      reasons.push('SMART 状态未知');
    }

    return {
      status,
      smartSupported: true,
      smartPassed,
      smartSource: 'smartctl',
      tempC,
      powerOnHours,
      powerCycles,
      wearPct,
      reallocatedSectors,
      pendingSectors,
      uncorrectableErrors,
      summary: reasons.join(' · '),
    };
  }

  if (sysfsTempC !== null) {
    const status: StorageDiskHealth['status'] = sysfsTempC >= 65 ? 'critical' : sysfsTempC >= 55 ? 'warning' : 'unknown';
    return {
      status,
      smartSupported: false,
      smartPassed: null,
      smartSource: 'sysfs',
      tempC: sysfsTempC,
      powerOnHours: null,
      powerCycles: null,
      wearPct: null,
      reallocatedSectors: null,
      pendingSectors: null,
      uncorrectableErrors: null,
      summary: `${diskName} 仅读取到 sysfs 温度（SMART 需免密 smartctl）`,
    };
  }

  return {
    status: 'unknown',
    smartSupported: false,
    smartPassed: null,
    smartSource: 'none',
    tempC: null,
    powerOnHours: null,
    powerCycles: null,
    wearPct: null,
    reallocatedSectors: null,
    pendingSectors: null,
    uncorrectableErrors: null,
    summary: '未读取到 SMART（可能缺少 smartctl 或免密 sudo 权限）',
  };
}

interface LsblkNode {
  name: string;
  kname: string;
  path: string;
  type: string;
  size: number;
  model: string;
  serial: string;
  vendor: string;
  tran: string;
  rota: boolean | number | string | null;
  mountpoint: string;
  fstype: string;
  state: string;
  pkname: string;
  children: LsblkNode[];
}

function parseLsblkNode(raw: unknown): LsblkNode | null {
  if (!isRecord(raw)) return null;
  const name = toStr(raw.name);
  if (!name) return null;
  const children = Array.isArray(raw.children)
    ? raw.children.map(parseLsblkNode).filter((item): item is LsblkNode => item !== null)
    : [];
  return {
    name,
    kname: toStr(raw.kname) || name,
    path: toStr(raw.path) || `/dev/${name}`,
    type: toStr(raw.type),
    size: toNum(raw.size) ?? 0,
    model: toStr(raw.model),
    serial: toStr(raw.serial),
    vendor: toStr(raw.vendor),
    tran: toStr(raw.tran),
    rota: (raw.rota as boolean | number | string | null) ?? null,
    mountpoint: toStr(raw.mountpoint),
    fstype: toStr(raw.fstype),
    state: toStr(raw.state),
    pkname: toStr(raw.pkname),
    children,
  };
}

/** 递归查找某个挂载点或设备路径关联的物理磁盘与 md 阵列。 */
function collectMountLineage(
  nodes: LsblkNode[],
  diskName: string,
  ancestorMd: string | null,
  mountToDisks: Map<string, Set<string>>,
  mountToMd: Map<string, string>,
  partitionsByDisk: Map<string, StorageDiskPartition[]>,
): void {
  for (const node of nodes) {
    const currentDisk = node.type === 'disk' ? node.name : diskName;
    const currentMd = /^md\d+$/.test(node.name) || node.type.startsWith('raid')
      ? node.name
      : ancestorMd;
    if (node.type === 'part' && currentDisk) {
      const list = partitionsByDisk.get(currentDisk) ?? [];
      list.push({
        name: node.name,
        sizeBytes: node.size,
        fsType: node.fstype,
        mountPoint: node.mountpoint,
      });
      partitionsByDisk.set(currentDisk, list);
    }
    if (node.mountpoint) {
      if (currentDisk) {
        const set = mountToDisks.get(node.mountpoint) ?? new Set<string>();
        set.add(currentDisk);
        mountToDisks.set(node.mountpoint, set);
      }
      if (currentMd) {
        mountToMd.set(node.mountpoint, currentMd);
      }
    }
    if (node.children.length > 0) {
      collectMountLineage(node.children, currentDisk, currentMd, mountToDisks, mountToMd, partitionsByDisk);
    }
  }
}

export function parseDriveReadOnlyOutput(
  output: string,
  meta: {
    hostId: string;
    hostName: string;
    role: InfraHostRole;
    transport: InfraTransport;
    latencyMs: number;
  },
): DriveHostSnapshot {
  const osBlock = extractFramedSection(output, 'OS');
  const osKv = parseKeyValueLines(osBlock);
  const isFnOs = Boolean(
    osKv.FNOS_TRIM_VERSION
    || osKv.FNOS_USR_TRIM === '1'
    || /FNOS_VOL=\/vol\d+/m.test(osBlock)
    || /fnos|trim|飞牛/i.test(osBlock),
  );
  const osLabel = isFnOs
    ? `飞牛 fnOS${osKv.FNOS_TRIM_VERSION ? ` ${osKv.FNOS_TRIM_VERSION}` : ''}`
    : osKv.PRETTY_NAME || osKv.SYS || 'Linux';

  const dfRows = parseDfOutput(extractFramedSection(output, 'DF'));
  const notes: string[] = [];

  const nonLinux = extractFramedSection(output, 'NON_LINUX');
  if (nonLinux) {
    notes.push('当前主机不是 Linux/fnOS，仅展示只读挂载卷容量（无 /proc/diskstats 与 SMART 物理盘详情）。');
  }

  // 解析 lsblk 树
  let lsblkNodes: LsblkNode[] = [];
  const lsblkRaw = extractFramedSection(output, 'LSBLK');
  if (lsblkRaw.startsWith('{')) {
    try {
      const parsed = JSON.parse(lsblkRaw);
      if (isRecord(parsed) && Array.isArray(parsed.blockdevices)) {
        lsblkNodes = parsed.blockdevices
          .map(parseLsblkNode)
          .filter((item): item is LsblkNode => item !== null);
      }
    } catch {
      notes.push('lsblk 输出解析不完整，物理磁盘明细可能受限。');
    }
  }

  const mountToDisks = new Map<string, Set<string>>();
  const mountToMd = new Map<string, string>();
  const partitionsByDisk = new Map<string, StorageDiskPartition[]>();
  collectMountLineage(lsblkNodes, '', null, mountToDisks, mountToMd, partitionsByDisk);

  const mdEntries = parseMdstat(extractFramedSection(output, 'MDSTAT'));
  const mdByName = new Map(mdEntries.map((entry) => [entry.mdName, entry]));

  // 解析实时磁盘读写速率
  const ds1 = parseDiskStats(extractFramedSection(output, 'DISKSTATS_1'));
  const ds2 = parseDiskStats(extractFramedSection(output, 'DISKSTATS_2'));
  const elapsedSec = ds1.uptimeSec !== null && ds2.uptimeSec !== null && ds2.uptimeSec > ds1.uptimeSec
    ? ds2.uptimeSec - ds1.uptimeSec
    : 0.25;

  const sysfsTemps = parseSysfsDiskTemps(extractFramedSection(output, 'SYSFS_TEMPS'));
  const smartBlock = extractFramedSection(output, 'SMART');
  const smartParsed = parseSmartBlocks(smartBlock);

  const diskNodes = lsblkNodes.filter(
    (node) => node.type === 'disk' && !/^(loop|ram|zram|sr|fd)/.test(node.name),
  );

  const disks: StorageDiskInfo[] = diskNodes.map((node) => {
    const s1 = ds1.stats.get(node.name);
    const s2 = ds2.stats.get(node.name);
    let readBytesPerSec: number | null = null;
    let writeBytesPerSec: number | null = null;
    let readIops: number | null = null;
    let writeIops: number | null = null;
    let ioUtilPct: number | null = null;
    if (s1 && s2 && elapsedSec > 0) {
      readBytesPerSec = Math.max(0, Math.round(((s2.sectorsRead - s1.sectorsRead) * 512) / elapsedSec));
      writeBytesPerSec = Math.max(0, Math.round(((s2.sectorsWritten - s1.sectorsWritten) * 512) / elapsedSec));
      readIops = Math.max(0, round1((s2.reads - s1.reads) / elapsedSec));
      writeIops = Math.max(0, round1((s2.writes - s1.writes) / elapsedSec));
      ioUtilPct = Math.max(0, Math.min(100, round1(((s2.ioMs - s1.ioMs) / (elapsedSec * 1000)) * 100)));
    }

    const tranLower = node.tran.toLowerCase();
    const isRotaFalse = node.rota === false || node.rota === 0 || node.rota === '0';
    const isRotaTrue = node.rota === true || node.rota === 1 || node.rota === '1';
    const mediaType: StorageDiskInfo['mediaType'] = tranLower === 'nvme' || node.name.startsWith('nvme')
      ? 'NVMe'
      : isRotaFalse
        ? 'SSD'
        : isRotaTrue
          ? 'HDD'
          : 'Unknown';

    const health = buildDiskHealth(
      node.name,
      smartParsed.byDisk.get(node.name),
      sysfsTemps.get(node.name) ?? null,
    );

    return {
      name: node.name,
      path: node.path,
      model: node.model || node.name,
      vendor: node.vendor,
      serial: node.serial,
      transport: node.tran || (mediaType === 'NVMe' ? 'nvme' : ''),
      mediaType,
      sizeBytes: node.size,
      state: node.state || 'running',
      readBytesPerSec,
      writeBytesPerSec,
      readIops,
      writeIops,
      ioUtilPct,
      health,
      partitions: partitionsByDisk.get(node.name) ?? [],
    };
  });

  if (disks.length > 0) {
    if (!smartParsed.available && !nonLinux) {
      notes.push('目标主机未检测到 smartctl（smartmontools），无法读取完整 SMART 属性。');
    } else if (/permission denied|operation not permitted/i.test(smartBlock)) {
      notes.push('当前采集账号无权读取部分或全部硬盘的 SMART 数据，磁盘健康状态以实际读数为准。');
    } else if (smartParsed.available && !disks.some(disk => disk.health.smartSupported)) {
      notes.push('已检测到 smartctl，但未读取到 SMART 健康信息，请检查采集权限和硬盘支持情况。');
    }
  }

  // 构建存储池列表：ZFS 优先 + df 真实存储卷（优先标注飞牛 /vol1, /vol2） + 独立 md RAID
  const pools: StoragePoolInfo[] = [];
  const usedMdNames = new Set<string>();

  const zpoolRaw = extractFramedSection(output, 'ZPOOL');
  for (const line of zpoolRaw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const parts = line.split('\t');
    if (parts.length < 6) continue;
    const [name, sizeStr, allocStr, freeStr, capStr, healthStr] = parts;
    const totalBytes = Number(sizeStr);
    const usedBytes = Number(allocStr);
    const availBytes = Number(freeStr);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) continue;
    const upper = healthStr.toUpperCase();
    const status: StoragePoolInfo['status'] = upper === 'ONLINE'
      ? 'healthy'
      : upper === 'DEGRADED' || upper === 'FAULTED'
        ? 'degraded'
        : 'unknown';
    pools.push({
      id: `zfs-${name}`,
      name: `ZFS 池 · ${name}`,
      kind: 'zfs',
      mountPoint: `/${name}`,
      device: name,
      fsType: 'zfs',
      raidLevel: 'ZFS',
      status,
      statusText: upper === 'ONLINE' ? '存储池健康 (ONLINE)' : `状态 ${healthStr}`,
      totalBytes,
      usedBytes,
      availBytes,
      usedPct: toNum(capStr.replace('%', '')) ?? round1((usedBytes / totalBytes) * 100),
      members: [],
      syncProgressPct: null,
    });
  }

  for (const fs of dfRows) {
    // 跳过太小的引导分区（如 /boot/efi），保留存储空间与主挂载点
    if ((fs.mount === '/boot' || fs.mount === '/boot/efi') && dfRows.length > 1) continue;
    const fnVolMatch = /^\/vol(\d+)$/.exec(fs.mount);
    const mdName = mountToMd.get(fs.mount) ?? (/\/dev\/(md\d+)$/.exec(fs.device)?.[1] ?? null);
    const md = mdName ? mdByName.get(mdName) : undefined;
    if (mdName) usedMdNames.add(mdName);
    const diskMembers = [...(mountToDisks.get(fs.mount) ?? [])];
    const members = diskMembers.length > 0 ? diskMembers : (md?.members ?? []);

    const kind: StoragePoolInfo['kind'] = fnVolMatch
      ? 'fnos-vol'
      : fs.fsType === 'btrfs'
        ? 'btrfs'
        : md
          ? 'mdraid'
          : fs.device.includes('/mapper/')
            ? 'lvm'
            : 'mount';

    const name = fnVolMatch
      ? `飞牛存储空间 ${fnVolMatch[1]} (${fs.mount})`
      : fs.mount === '/'
        ? '系统根卷 (/)'
        : fs.mount;

    pools.push({
      id: `mount-${fs.mount}`,
      name,
      kind,
      mountPoint: fs.mount,
      device: fs.device,
      fsType: fs.fsType,
      raidLevel: md?.raidLevel ?? (fnVolMatch ? 'Basic / LVM' : null),
      status: md?.status ?? 'healthy',
      statusText: md?.statusText ?? '已挂载（只读监测）',
      totalBytes: fs.totalBytes,
      usedBytes: fs.usedBytes,
      availBytes: fs.availBytes,
      usedPct: fs.usedPct,
      members,
      syncProgressPct: md?.syncProgressPct ?? null,
    });
  }

  // 未被 df 直接映射的独立 md RAID 阵列也展示出来，避免漏掉降级阵列
  for (const md of mdEntries) {
    if (usedMdNames.has(md.mdName)) continue;
    pools.push({
      id: `md-${md.mdName}`,
      name: `RAID 阵列 (${md.mdName})`,
      kind: 'mdraid',
      mountPoint: '',
      device: `/dev/${md.mdName}`,
      fsType: 'mdraid',
      raidLevel: md.raidLevel,
      status: md.status,
      statusText: md.statusText,
      totalBytes: 0,
      usedBytes: 0,
      availBytes: 0,
      usedPct: 0,
      members: md.members,
      syncProgressPct: md.syncProgressPct,
    });
  }

  // 飞牛存储空间排在最前，其余按容量降序
  pools.sort((a, b) => {
    const rank = (kind: StoragePoolInfo['kind']) => (kind === 'fnos-vol' ? 0 : kind === 'zfs' ? 1 : kind === 'mdraid' ? 2 : 3);
    return rank(a.kind) - rank(b.kind) || b.totalBytes - a.totalBytes;
  });

  // 汇总统计（容量汇总以飞牛存储空间或非重复池为准）
  const capacityPools = pools.some((pool) => pool.kind === 'fnos-vol')
    ? pools.filter((pool) => pool.kind === 'fnos-vol')
    : pools.filter((pool) => pool.totalBytes > 0);
  const totalBytes = capacityPools.reduce((sum, pool) => sum + pool.totalBytes, 0);
  const usedBytes = capacityPools.reduce((sum, pool) => sum + pool.usedBytes, 0);
  const availBytes = capacityPools.reduce((sum, pool) => sum + pool.availBytes, 0);
  const totalReadBytesPerSec = disks.reduce((sum, disk) => sum + (disk.readBytesPerSec ?? 0), 0);
  const totalWriteBytesPerSec = disks.reduce((sum, disk) => sum + (disk.writeBytesPerSec ?? 0), 0);
  const diskTemps = disks.map((disk) => disk.health.tempC).filter((t): t is number => t !== null);

  return {
    hostId: meta.hostId,
    hostName: meta.hostName,
    role: meta.role,
    transport: meta.transport,
    online: true,
    sampledAt: Date.now(),
    latencyMs: meta.latencyMs,
    error: null,
    isFnOs,
    osLabel,
    readOnlyEnforced: true,
    summary: {
      poolCount: pools.length,
      diskCount: disks.length,
      totalBytes,
      usedBytes,
      availBytes,
      usedPct: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : 0,
      totalReadBytesPerSec,
      totalWriteBytesPerSec,
      maxTempC: diskTemps.length > 0 ? Math.max(...diskTemps) : null,
      unhealthyDisks: disks.filter((disk) => disk.health.status === 'critical' || disk.health.status === 'warning').length,
      degradedPools: pools.filter((pool) => pool.status === 'degraded' || pool.status === 'rebuilding').length,
    },
    pools,
    disks,
    notes,
  };
}
