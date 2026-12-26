import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoContainer, demoOverview } from '@/app/server/demo-infra.server';
import https from 'node:https';

import axios from 'axios';

import { applyAppConfigEnvOverrides, getResolvedAppSetting } from '@/app/server/app-config.server';
import { getNetDashCachedResult, peekNetDashCachedResult } from '@/app/server/netdash-cache.server';
import {
  buildValidatedHostRecord,
  getStoredInfraHost,
  invalidateInfraCaches,
  listStoredInfraHosts,
  revealInfraSecret,
  type StoredInfraHostRecord,
} from '@/app/server/netdash-infra-config.server';
import {
  parseDockerInspectOutput,
  parseDockerOverviewOutput,
  parseDriveReadOnlyOutput,
  parseHostMetricsOutput,
  parseProbeOutput,
  sanitizeLogLines,
} from '@/app/server/netdash-infra-parsers.server';
import {
  assertValidContainerId,
  assertValidDockerAction,
  clampLogTail,
  runControlledDockerAction,
  runControlledDockerInspect,
  runControlledDockerLogs,
  runControlledDockerOverviewScript,
  runControlledDriveScript,
  runControlledMetricsScript,
  runControlledProbe,
  sanitizeLogSince,
} from '@/app/server/netdash-infra-ssh.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { recordNetDashOperation } from '@/app/server/netdash-recovery.server';

import type {
  DockerActionResult,
  DockerActionType,
  DockerContainerDetail,
  DockerContainerLogs,
  DockerHostSnapshot,
  DockerOverviewResponse,
  DriveHostSnapshot,
  DriveOverviewResponse,
  HostConnectionTestResult,
  HostMetricsSnapshot,
  InfraHostInput,
  InfraServersOverview,
  StoragePoolInfo,
} from '@/app/types/netdash-infra.type';

/**
 * 多主机服务器监控、Docker 容器管理与飞牛只读存储核心业务服务。
 *
 * - 支持多主机并发采集（限流），单机异常独立容错，不伪造任何假数据；
 * - 支持 SSH（严格主机密钥校验）、本机、Proxmox VE API、OpenWrt ubus 四种真实接入方式；
 * - Docker 写操作仅开放 start / stop / restart，并记录审计日志；存储模块全程只读。
 */

const METRICS_CACHE_TTL_MS = 10_000;
const DOCKER_CACHE_TTL_MS = 30_000;
const PREVIEW_TTL_MS = 10 * 60_000;
const DRIVE_CACHE_TTL_MS = 15_000;
const HOST_CONCURRENCY = 4;
const API_TIMEOUT_MS = 8_000;

const insecureHttpsAgent = new https.Agent({ rejectUnauthorized: false });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

async function mapConcurrent<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function runNext() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx]);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => runNext());
  await Promise.all(runners);
  return results;
}

/* ---------- Proxmox 真实接口采集 ---------- */

async function resolveProxmoxAuth(host: StoredInfraHostRecord): Promise<{
  baseUrl: string;
  tokenId: string;
  tokenSecret: string;
  tlsInsecure: boolean;
}> {
  if (host.useEnvProxmox) {
    const [url, id, secret] = await Promise.all([
      getResolvedAppSetting('PROXMOX_URL'),
      getResolvedAppSetting('PROXMOX_TOKEN_ID'),
      getResolvedAppSetting('PROXMOX_TOKEN_SECRET'),
    ]);
    const baseUrl = asString(url).replace(/\/+$/, '');
    const tokenId = asString(id);
    const tokenSecret = asString(secret);
    if (!baseUrl || !tokenId || !tokenSecret) {
      throw new Error('全局 PROXMOX_URL / PROXMOX_TOKEN_ID / PROXMOX_TOKEN_SECRET 尚未完整配置');
    }
    return { baseUrl, tokenId, tokenSecret, tlsInsecure: host.tlsInsecure };
  }
  const tokenSecret = revealInfraSecret(host.encryptedProxmoxTokenSecret);
  if (!host.apiUrl || !host.proxmoxTokenId || !tokenSecret) {
    throw new Error('Proxmox API 地址或只读 Token 凭据未配置完整');
  }
  return {
    baseUrl: host.apiUrl.replace(/\/+$/, ''),
    tokenId: host.proxmoxTokenId,
    tokenSecret,
    tlsInsecure: host.tlsInsecure,
  };
}

async function proxmoxGet(
  auth: { baseUrl: string; tokenId: string; tokenSecret: string; tlsInsecure: boolean },
  pathname: string,
): Promise<unknown> {
  const response = await axios.get<unknown>(`${auth.baseUrl}${pathname}`, {
    headers: { Authorization: `PVEAPIToken=${auth.tokenId}=${auth.tokenSecret}` },
    httpsAgent: auth.tlsInsecure ? insecureHttpsAgent : undefined,
    timeout: API_TIMEOUT_MS,
  });
  const body = isRecord(response.data) ? response.data : {};
  return body.data;
}

async function collectProxmoxMetrics(host: StoredInfraHostRecord): Promise<HostMetricsSnapshot> {
  const startedAt = Date.now();
  const auth = await resolveProxmoxAuth(host);
  const rawResources = await proxmoxGet(auth, '/api2/json/cluster/resources');
  const resources = Array.isArray(rawResources) ? rawResources.filter(isRecord) : [];

  // 单独接入的 VM / LXC 只展示该实例的数据，避免重复统计宿主机资源。
  if (host.proxmoxGuestId !== undefined) {
    const guest = resources.find(item => (item.type === 'lxc' || item.type === 'qemu')
      && asNumber(item.vmid) === host.proxmoxGuestId && !item.template);
    if (!guest) throw new Error(`Proxmox 未找到实例 ${host.proxmoxGuestId}，请核对编号和读取权限`);
    if (guest.status !== 'running') return offlineMetrics(host, new Error(`实例状态为 ${guest.status}`));
    const cpu = asNumber(guest.cpu);
    const total = asNumber(guest.maxmem);
    const used = asNumber(guest.mem);
    const capacity = asNumber(guest.maxdisk);
    const occupied = asNumber(guest.disk);
    const isLxc = guest.type === 'lxc';
    return {
      hostId: host.id, hostName: host.name, role: host.role, transport: host.transport,
      serviceHostTag: host.serviceHostTag, capabilities: host.capabilities,
      online: true, error: null, sampledAt: Date.now(), latencyMs: Date.now() - startedAt,
      system: {
        hostname: asString(guest.name) || host.name, os: `Proxmox ${isLxc ? 'LXC' : 'VM'} ${host.proxmoxGuestId}`,
        uptimeSec: asNumber(guest.uptime), arch: '', kernel: '', cpuModel: '',
      },
      cpu: { cores: asNumber(guest.maxcpu), usagePct: cpu === null ? null : round1(cpu * 100),
        load1: null, load5: null, load15: null },
      memory: {
        totalBytes: total, usedBytes: used,
        availableBytes: total && used !== null ? Math.max(total - used, 0) : null,
        usedPct: total && used !== null ? round1(used / total * 100) : null,
        swapTotalBytes: null, swapUsedBytes: null,
      },
      temperatures: [], maxTempC: null,
      filesystems: isLxc && capacity && occupied !== null ? [{
        mount: '/', device: 'rootfs', fsType: 'LXC', totalBytes: capacity, usedBytes: occupied,
        availBytes: Math.max(capacity - occupied, 0), usedPct: round1(occupied / capacity * 100),
      }] : [],
      network: { rxBytesPerSec: null, txBytesPerSec: null, interfaces: [] },
    };
  }

  const nodes = resources.filter((item) => item.type === 'node');
  const onlineNodes = nodes.filter((item) => item.status === 'online');
  const vms = resources.filter((item) => item.type === 'qemu' && item.template !== 1);
  const lxcs = resources.filter((item) => item.type === 'lxc' && item.template !== 1);

  const maxCpu = onlineNodes.reduce((sum, node) => sum + (asNumber(node.maxcpu) ?? 0), 0);
  const usedCpu = onlineNodes.reduce(
    (sum, node) => sum + (asNumber(node.cpu) ?? 0) * (asNumber(node.maxcpu) ?? 0),
    0,
  );
  const maxMem = onlineNodes.reduce((sum, node) => sum + (asNumber(node.maxmem) ?? 0), 0);
  const usedMem = onlineNodes.reduce((sum, node) => sum + (asNumber(node.mem) ?? 0), 0);
  const primaryNode = onlineNodes[0] ?? nodes[0];
  const nodeName = primaryNode ? asString(primaryNode.node) : '';

  let load1: number | null = null;
  let load5: number | null = null;
  let load15: number | null = null;
  let kernel = '';
  let os = 'Proxmox VE';
  let cpuModel = '';
  let swapTotalBytes: number | null = null;
  let swapUsedBytes: number | null = null;
  let uptimeSec = primaryNode ? asNumber(primaryNode.uptime) : null;

  if (nodeName) {
    try {
      const statusRaw = await proxmoxGet(auth, `/api2/json/nodes/${encodeURIComponent(nodeName)}/status`);
      if (isRecord(statusRaw)) {
        const loadavg = Array.isArray(statusRaw.loadavg) ? statusRaw.loadavg : [];
        if (loadavg.length >= 3) {
          load1 = asNumber(loadavg[0]);
          load5 = asNumber(loadavg[1]);
          load15 = asNumber(loadavg[2]);
        }
        kernel = asString(statusRaw.kversion);
        const pveVer = asString(statusRaw.pveversion);
        if (pveVer) os = `Proxmox VE (${pveVer.split('/')[1] ?? pveVer})`;
        if (isRecord(statusRaw.cpuinfo)) {
          cpuModel = asString(statusRaw.cpuinfo.model);
        }
        if (isRecord(statusRaw.swap)) {
          swapTotalBytes = asNumber(statusRaw.swap.total);
          swapUsedBytes = asNumber(statusRaw.swap.used);
        }
        uptimeSec = asNumber(statusRaw.uptime) ?? uptimeSec;
      }
    } catch {
      // nodes/:node/status 权限不足时保留 cluster/resources 汇总数据
    }
  }

  const storages = resources.filter((item) => item.type === 'storage' && (asNumber(item.maxdisk) ?? 0) > 0);
  const filesystems = storages.slice(0, 12).map((storage) => {
    const totalBytes = asNumber(storage.maxdisk) ?? 0;
    const usedBytes = asNumber(storage.disk) ?? 0;
    const availBytes = Math.max(0, totalBytes - usedBytes);
    return {
      mount: `${asString(storage.node) || 'cluster'}:${asString(storage.storage)}`,
      device: asString(storage.plugintype) || 'storage',
      fsType: asString(storage.plugintype) || 'pve',
      totalBytes,
      usedBytes,
      availBytes,
      usedPct: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : 0,
    };
  });

  return {
    hostId: host.id,
    hostName: host.name,
    role: host.role,
    transport: host.transport,
    serviceHostTag: host.serviceHostTag,
    capabilities: { ...host.capabilities },
    online: onlineNodes.length > 0 || nodes.length === 0,
    sampledAt: Date.now(),
    latencyMs: Date.now() - startedAt,
    error: null,
    system: {
      hostname: nodeName || host.name,
      os,
      kernel,
      arch: 'x86_64',
      uptimeSec,
      cpuModel,
    },
    cpu: {
      usagePct: maxCpu > 0 ? round1((usedCpu / maxCpu) * 100) : null,
      cores: maxCpu > 0 ? maxCpu : null,
      load1: load1 !== null ? round1(load1) : null,
      load5: load5 !== null ? round1(load5) : null,
      load15: load15 !== null ? round1(load15) : null,
    },
    memory: {
      totalBytes: maxMem > 0 ? maxMem : null,
      usedBytes: maxMem > 0 ? usedMem : null,
      availableBytes: maxMem > 0 ? Math.max(0, maxMem - usedMem) : null,
      usedPct: maxMem > 0 ? round1((usedMem / maxMem) * 100) : null,
      swapTotalBytes,
      swapUsedBytes,
    },
    temperatures: [],
    maxTempC: null,
    filesystems,
    network: { rxBytesPerSec: null, txBytesPerSec: null, interfaces: [] },
    proxmox: {
      nodesOnline: onlineNodes.length,
      nodesTotal: nodes.length,
      vmsRunning: vms.filter((item) => item.status === 'running').length,
      vmsTotal: vms.length,
      lxcRunning: lxcs.filter((item) => item.status === 'running').length,
      lxcTotal: lxcs.length,
    },
  };
}

async function collectProxmoxDrive(host: StoredInfraHostRecord): Promise<DriveHostSnapshot> {
  const startedAt = Date.now();
  const auth = await resolveProxmoxAuth(host);
  const rawResources = await proxmoxGet(auth, '/api2/json/cluster/resources?type=storage');
  const storages = Array.isArray(rawResources) ? rawResources.filter(isRecord) : [];

  const pools: StoragePoolInfo[] = storages.map((item) => {
    const node = asString(item.node);
    const storage = asString(item.storage);
    const plugin = asString(item.plugintype) || 'storage';
    const totalBytes = asNumber(item.maxdisk) ?? 0;
    const usedBytes = asNumber(item.disk) ?? 0;
    const availBytes = Math.max(0, totalBytes - usedBytes);
    const statusRaw = asString(item.status).toLowerCase();
    const status: StoragePoolInfo['status'] = statusRaw === 'available'
      ? 'healthy'
      : statusRaw === 'unknown'
        ? 'unknown'
        : 'degraded';
    return {
      id: `pve-${node}-${storage}`,
      name: `${storage}${node ? ` (${node})` : ''}`,
      kind: 'proxmox',
      mountPoint: asString(item.content) || plugin,
      device: plugin,
      fsType: plugin,
      raidLevel: null,
      status,
      statusText: statusRaw === 'available' ? '可用 (PVE 只读)' : `状态 ${statusRaw || '未知'}`,
      totalBytes,
      usedBytes,
      availBytes,
      usedPct: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : 0,
      members: [],
      syncProgressPct: null,
    };
  });

  const totalBytes = pools.reduce((sum, pool) => sum + pool.totalBytes, 0);
  const usedBytes = pools.reduce((sum, pool) => sum + pool.usedBytes, 0);
  const availBytes = pools.reduce((sum, pool) => sum + pool.availBytes, 0);

  return {
    hostId: host.id,
    hostName: host.name,
    role: host.role,
    transport: host.transport,
    online: true,
    sampledAt: Date.now(),
    latencyMs: Date.now() - startedAt,
    error: null,
    isFnOs: false,
    osLabel: 'Proxmox VE Storage API',
    readOnlyEnforced: true,
    summary: {
      poolCount: pools.length,
      diskCount: 0,
      totalBytes,
      usedBytes,
      availBytes,
      usedPct: totalBytes > 0 ? round1((usedBytes / totalBytes) * 100) : 0,
      totalReadBytesPerSec: 0,
      totalWriteBytesPerSec: 0,
      maxTempC: null,
      unhealthyDisks: 0,
      degradedPools: pools.filter((pool) => pool.status === 'degraded').length,
    },
    pools,
    disks: [],
    notes: ['Proxmox API 模式仅读取集群存储池容量；如需物理盘 SMART 与实时读写速率，可改用 SSH 接入。'],
  };
}

/* ---------- OpenWrt ubus 现有接口采集 ---------- */

async function collectOpenWrtMetrics(host: StoredInfraHostRecord): Promise<HostMetricsSnapshot> {
  const startedAt = Date.now();
  await applyAppConfigEnvOverrides();
  const { board, info, snapshot } = await executeOpenWrtUbus(async (call) => {
    const [boardRes, infoRes, snapRes] = await Promise.all([
      call({ object: 'system', method: 'board' }),
      call({ object: 'system', method: 'info' }),
      call({ object: 'maofan', method: 'snapshot', allowErrorCodes: [4, 6] }).catch(
        (): Record<string, unknown> => ({}),
      ),
    ]);
    return { board: boardRes, info: infoRes, snapshot: snapRes };
  });

  const release = isRecord(board.release) ? board.release : {};
  const mem = isRecord(info.memory) ? info.memory : {};
  const swap = isRecord(info.swap) ? info.swap : {};
  const loadArr = Array.isArray(info.load) ? info.load : [];
  const totalBytes = asNumber(mem.total);
  const freeBytes = asNumber(mem.free) ?? 0;
  const bufferedBytes = asNumber(mem.buffered) ?? 0;
  const cachedBytes = asNumber(mem.cached) ?? 0;
  const availableBytes = asNumber(mem.available) ?? (freeBytes + bufferedBytes + cachedBytes);
  const usedBytes = totalBytes !== null ? Math.max(0, totalBytes - availableBytes) : null;

  const snapRecord = isRecord(snapshot) ? snapshot : {};
  const wanRate = isRecord(snapRecord.latest_rate) ? snapRecord.latest_rate : {};
  const snapSys = isRecord(snapRecord.system) ? snapRecord.system : snapRecord;
  const cpuPct = asNumber(snapRecord.cpu_percent) ?? asNumber(snapSys.cpu_usage) ?? asNumber(snapSys.cpu);
  const tempC = asNumber(snapSys.temperature) ?? asNumber(snapSys.temp);
  const temperatures = tempC !== null && tempC > 0 && tempC < 130
    ? [{ label: 'OpenWrt 芯片温度', sensor: 'ubus', tempC: round1(tempC), highC: null }]
    : [];

  return {
    hostId: host.id,
    hostName: host.name,
    role: host.role,
    transport: host.transport,
    serviceHostTag: host.serviceHostTag,
    capabilities: { ...host.capabilities },
    online: true,
    sampledAt: Date.now(),
    latencyMs: Date.now() - startedAt,
    error: null,
    system: {
      hostname: asString(board.hostname) || host.name,
      os: asString(release.description) || 'OpenWrt',
      kernel: asString(board.kernel),
      arch: asString(board.system),
      uptimeSec: asNumber(info.uptime),
      cpuModel: asString(board.model),
    },
    cpu: {
      usagePct: cpuPct !== null ? round1(cpuPct) : null,
      cores: null,
      load1: loadArr[0] !== undefined ? round1(Number(loadArr[0]) / 65536) : null,
      load5: loadArr[1] !== undefined ? round1(Number(loadArr[1]) / 65536) : null,
      load15: loadArr[2] !== undefined ? round1(Number(loadArr[2]) / 65536) : null,
    },
    memory: {
      totalBytes,
      usedBytes,
      availableBytes: totalBytes !== null ? availableBytes : null,
      usedPct: totalBytes && usedBytes !== null ? round1((usedBytes / totalBytes) * 100) : null,
      swapTotalBytes: asNumber(swap.total),
      swapUsedBytes: asNumber(swap.total) !== null && asNumber(swap.free) !== null
        ? Math.max(0, (asNumber(swap.total) ?? 0) - (asNumber(swap.free) ?? 0))
        : null,
    },
    temperatures,
    maxTempC: temperatures.length > 0 ? temperatures[0].tempC : null,
    filesystems: [],
    network: { rxBytesPerSec: asNumber(wanRate.rx), txBytesPerSec: asNumber(wanRate.tx), interfaces: [] },
  };
}

interface OverviewOptions<T> {
  hostId?: string;
  forceRefresh?: boolean;
  onPreview?: (host: T, index: number, total: number) => void;
}

/** 首屏先发可用快照，缺少快照的主机采完即发。最终结果仍按配置顺序返回。 */
async function collectOverview<T extends HostMetricsSnapshot | DockerHostSnapshot>(
  targets: StoredInfraHostRecord[],
  kind: 'metrics' | 'docker',
  collect: (host: StoredInfraHostRecord) => Promise<T>,
  options?: OverviewOptions<T>,
) {
  const ttl = kind === 'metrics' ? METRICS_CACHE_TTL_MS : DOCKER_CACHE_TTL_MS;
  const preview = options?.forceRefresh ? undefined : options?.onPreview;
  const jobs = targets.map((host, index) => {
    const key = `netdash:infra:${kind}:${host.id}`;
    const cached = preview && peekNetDashCachedResult<T>(key);
    return { host, key, index, cached };
  });
  const needsUpdate = jobs.some(({ cached }) => !cached || Date.now() - cached.sampledAt >= ttl);
  if (preview && needsUpdate) {
    for (const { cached, index } of jobs) {
      if (cached?.online) preview(cached, index, jobs.length);
    }
  }
  return mapConcurrent(jobs, HOST_CONCURRENCY, async ({ host, key, index, cached }) => {
    const result = await getNetDashCachedResult(key, ttl, () => collect(host), {
      forceRefresh: options?.forceRefresh,
      staleTtlMs: PREVIEW_TTL_MS,
    });
    if (preview && needsUpdate && jobs.length > 1 && !cached?.online) preview(result, index, jobs.length);
    return result;
  });
}

/* ---------- 聚合采集：服务器监控 ---------- */

function offlineMetrics(host: StoredInfraHostRecord, error: unknown): HostMetricsSnapshot {
  return {
    hostId: host.id,
    hostName: host.name,
    role: host.role,
    transport: host.transport,
    serviceHostTag: host.serviceHostTag,
    capabilities: { ...host.capabilities },
    online: false,
    sampledAt: Date.now(),
    latencyMs: null,
    error: error instanceof Error ? error.message : '主机采集失败',
    system: null,
    cpu: { usagePct: null, cores: null, load1: null, load5: null, load15: null },
    memory: {
      totalBytes: null,
      usedBytes: null,
      availableBytes: null,
      usedPct: null,
      swapTotalBytes: null,
      swapUsedBytes: null,
    },
    temperatures: [],
    maxTempC: null,
    filesystems: [],
    network: { rxBytesPerSec: null, txBytesPerSec: null, interfaces: [] },
  };
}

async function collectSingleHostMetrics(host: StoredInfraHostRecord): Promise<HostMetricsSnapshot> {
  try {
    if (host.transport === 'proxmox') return await collectProxmoxMetrics(host);
    if (host.transport === 'openwrt') return await collectOpenWrtMetrics(host);
    const startedAt = Date.now();
    const output = await runControlledMetricsScript(host);
    return parseHostMetricsOutput(output, {
      hostId: host.id,
      hostName: host.name,
      role: host.role,
      transport: host.transport,
      serviceHostTag: host.serviceHostTag,
      capabilities: host.capabilities,
      latencyMs: Date.now() - startedAt,
    });
  } catch (error) {
    return offlineMetrics(host, error);
  }
}

export async function getInfraServersOverview(options?: OverviewOptions<HostMetricsSnapshot>): Promise<InfraServersOverview> {
  if (isDemoHome()) return demoOverview('servers', options?.hostId);
  const allHosts = await listStoredInfraHosts();
  const enabledHosts = allHosts.filter((host) => host.enabled && host.capabilities.metrics);
  const targets = options?.hostId
    ? enabledHosts.filter((host) => host.id === options.hostId)
    : enabledHosts;

  const snapshots = await collectOverview(targets, 'metrics', collectSingleHostMetrics, options);

  return {
    hosts: snapshots,
    configuredCount: allHosts.length,
    enabledCount: enabledHosts.length,
    onlineCount: snapshots.filter((item) => item.online).length,
    sampledAt: snapshots.length ? Math.max(...snapshots.map(host => host.sampledAt)) : Date.now(),
  };
}

/* ---------- 聚合采集：Docker 容器管理 ---------- */

async function collectSingleDockerHost(host: StoredInfraHostRecord): Promise<DockerHostSnapshot> {
  const startedAt = Date.now();
  try {
    const output = await runControlledDockerOverviewScript(host);
    const parsed = parseDockerOverviewOutput(output);
    return {
      hostId: host.id,
      hostName: host.name,
      role: host.role,
      transport: host.transport,
      online: parsed.error === null,
      sampledAt: Date.now(),
      latencyMs: Date.now() - startedAt,
      error: parsed.error,
      engine: parsed.engine,
      containers: parsed.containers,
      images: parsed.images,
    };
  } catch (error) {
    return {
      hostId: host.id,
      hostName: host.name,
      role: host.role,
      transport: host.transport,
      online: false,
      sampledAt: Date.now(),
      latencyMs: null,
      error: error instanceof Error ? error.message : 'Docker 数据采集失败',
      engine: null,
      containers: [],
      images: [],
    };
  }
}

async function requireDockerHost(hostId: string): Promise<StoredInfraHostRecord> {
  const host = await getStoredInfraHost(hostId);
  if (!host) throw new Error(`未找到主机配置：${hostId}`);
  if (!host.enabled) throw new Error(`主机「${host.name}」已停用`);
  if (!host.capabilities.docker || (host.transport !== 'ssh' && host.transport !== 'local')) {
    throw new Error(`主机「${host.name}」未启用 Docker 管理能力`);
  }
  return host;
}

export async function getInfraDockerOverview(options?: OverviewOptions<DockerHostSnapshot>): Promise<DockerOverviewResponse> {
  if (isDemoHome()) return demoOverview('docker', options?.hostId);
  const allHosts = await listStoredInfraHosts();
  const dockerHosts = allHosts.filter(
    (host) => host.enabled && host.capabilities.docker && (host.transport === 'ssh' || host.transport === 'local'),
  );
  const targets = options?.hostId
    ? dockerHosts.filter((host) => host.id === options.hostId)
    : dockerHosts;

  const hosts = await collectOverview(targets, 'docker', collectSingleDockerHost, options);
  return { hosts, sampledAt: hosts.length ? Math.max(...hosts.map(host => host.sampledAt)) : Date.now() };
}

export async function getInfraDockerContainerDetail(
  hostId: string,
  containerId: string,
): Promise<DockerContainerDetail> {
  if (isDemoHome()) return (await demoContainer(hostId, containerId)).detail;
  const host = await requireDockerHost(hostId);
  const safeId = assertValidContainerId(containerId);
  const raw = await runControlledDockerInspect(host, safeId);
  return parseDockerInspectOutput(raw, host.id, host.name);
}

export async function getInfraDockerContainerLogs(
  hostId: string,
  containerId: string,
  options?: { tail?: number; since?: string | null; maxLines?: number },
): Promise<DockerContainerLogs> {
  if (isDemoHome()) return (await demoContainer(hostId, containerId)).logs;
  const host = await requireDockerHost(hostId);
  const safeId = assertValidContainerId(containerId);
  const maxLines = options?.maxLines ?? 500;
  const tail = clampLogTail(options?.tail, maxLines, 100);
  const since = sanitizeLogSince(options?.since ?? undefined);
  const { output, truncated } = await runControlledDockerLogs(host, safeId, tail, since ?? undefined);
  const lines = sanitizeLogLines(output, maxLines);
  return {
    hostId: host.id,
    hostName: host.name,
    containerId: safeId,
    containerName: safeId,
    tail,
    since,
    truncated,
    lines,
    sampledAt: Date.now(),
  };
}

const DOCKER_ACTION_LABELS: Record<DockerActionType, string> = {
  start: '启动',
  stop: '停止',
  restart: '重启',
};

export async function executeInfraDockerAction(params: {
  hostId: string;
  containerId: string;
  containerName?: string;
  action: DockerActionType;
  actor: string;
  reason?: string;
}): Promise<DockerActionResult> {
  if (isDemoHome()) return (await demoContainer(params.hostId, params.containerId)).apply(params.action);
  const host = await requireDockerHost(params.hostId);
  const safeId = assertValidContainerId(params.containerId);
  const action = assertValidDockerAction(params.action);
  const displayName = (params.containerName?.trim() || safeId).slice(0, 128);
  const label = DOCKER_ACTION_LABELS[action];

  try {
    await runControlledDockerAction(host, safeId, action);
    invalidateInfraCaches(host.id);
    const outcome = `已在主机「${host.name}」${label}容器 ${displayName}`;
    await recordNetDashOperation({
      operation: 'service-restart',
      actor: params.actor,
      status: 'succeeded',
      reason: params.reason?.trim() || `Docker 容器${label}：${host.name} / ${displayName}`,
      evidence: [`host=${host.id}`, `container=${safeId}`, `action=${action}`],
      outcome,
    }).catch((err) => console.error('记录 Docker 审计日志失败:', err));

    return {
      hostId: host.id,
      hostName: host.name,
      containerId: safeId,
      containerName: displayName,
      action,
      ok: true,
      message: outcome,
      completedAt: Date.now(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : `容器${label}失败`;
    await recordNetDashOperation({
      operation: 'service-restart',
      actor: params.actor,
      status: 'failed',
      reason: params.reason?.trim() || `Docker 容器${label}：${host.name} / ${displayName}`,
      evidence: [`host=${host.id}`, `container=${safeId}`, `action=${action}`],
      error: message,
    }).catch((err) => console.error('记录 Docker 失败审计日志失败:', err));
    throw new Error(message);
  }
}

/* ---------- 聚合采集：飞牛 / NAS 只读存储监测 ---------- */

function offlineDrive(host: StoredInfraHostRecord, error: unknown): DriveHostSnapshot {
  return {
    hostId: host.id,
    hostName: host.name,
    role: host.role,
    transport: host.transport,
    online: false,
    sampledAt: Date.now(),
    latencyMs: null,
    error: error instanceof Error ? error.message : '存储监测数据读取失败',
    isFnOs: host.role === 'nas-fnos',
    osLabel: '',
    readOnlyEnforced: true,
    summary: {
      poolCount: 0,
      diskCount: 0,
      totalBytes: 0,
      usedBytes: 0,
      availBytes: 0,
      usedPct: 0,
      totalReadBytesPerSec: 0,
      totalWriteBytesPerSec: 0,
      maxTempC: null,
      unhealthyDisks: 0,
      degradedPools: 0,
    },
    pools: [],
    disks: [],
    notes: [],
  };
}

async function collectSingleDriveHost(
  host: StoredInfraHostRecord,
  forceRefresh: boolean,
): Promise<DriveHostSnapshot> {
  const loader = async (): Promise<DriveHostSnapshot> => {
    try {
      if (host.transport === 'proxmox') return await collectProxmoxDrive(host);
      const startedAt = Date.now();
      const output = await runControlledDriveScript(host);
      return parseDriveReadOnlyOutput(output, {
        hostId: host.id,
        hostName: host.name,
        role: host.role,
        transport: host.transport,
        latencyMs: Date.now() - startedAt,
      });
    } catch (error) {
      return offlineDrive(host, error);
    }
  };

  if (forceRefresh) return loader();
  return getNetDashCachedResult(`netdash:infra:drive:${host.id}`, DRIVE_CACHE_TTL_MS, loader);
}

export async function getInfraDriveOverview(options?: {
  hostId?: string;
  forceRefresh?: boolean;
}): Promise<DriveOverviewResponse> {
  if (isDemoHome()) return demoOverview('drive', options?.hostId);
  const allHosts = await listStoredInfraHosts();
  const driveHosts = allHosts.filter(
    (host) => host.enabled && host.capabilities.drive && host.transport !== 'openwrt',
  );
  // 飞牛 NAS 节点优先排前面
  driveHosts.sort((a, b) => (a.role === 'nas-fnos' ? 0 : 1) - (b.role === 'nas-fnos' ? 0 : 1));
  const targets = options?.hostId
    ? driveHosts.filter((host) => host.id === options.hostId)
    : driveHosts;

  const hosts = await mapConcurrent(targets, HOST_CONCURRENCY, (host) =>
    collectSingleDriveHost(host, Boolean(options?.forceRefresh)),
  );
  return { hosts, sampledAt: Date.now() };
}

/* ---------- 连接测试（保存前或已保存主机均可） ---------- */

export async function testInfraHostConnection(
  input: { hostId?: string; draft?: InfraHostInput },
): Promise<HostConnectionTestResult> {
  const startedAt = Date.now();
  let host: StoredInfraHostRecord;
  if (input.draft) {
    const existing = input.draft.id ? await getStoredInfraHost(input.draft.id) : null;
    host = buildValidatedHostRecord(input.draft, existing);
  } else if (input.hostId) {
    const found = await getStoredInfraHost(input.hostId);
    if (!found) throw new Error(`未找到主机配置：${input.hostId}`);
    host = found;
  } else {
    throw new Error('缺少测试目标主机参数');
  }

  try {
    if (host.transport === 'proxmox') {
      const snap = await collectProxmoxMetrics(host);
      return {
        ok: snap.online,
        transport: host.transport,
        latencyMs: Date.now() - startedAt,
        hostname: snap.system?.hostname ?? host.name,
        os: snap.system?.os ?? 'Proxmox VE',
        dockerAvailable: false,
        isFnOs: false,
        message: snap.proxmox
          ? `Proxmox 连接成功：${snap.proxmox.nodesOnline}/${snap.proxmox.nodesTotal} 节点在线，${snap.proxmox.vmsRunning} 台 VM 与 ${snap.proxmox.lxcRunning} 台 LXC 运行中`
          : snap.error || `Proxmox 连接成功（${snap.system?.hostname || host.name}）`,
        testedAt: Date.now(),
      };
    }

    if (host.transport === 'openwrt') {
      const snap = await collectOpenWrtMetrics(host);
      return {
        ok: snap.online,
        transport: host.transport,
        latencyMs: Date.now() - startedAt,
        hostname: snap.system?.hostname ?? host.name,
        os: snap.system?.os ?? 'OpenWrt',
        dockerAvailable: false,
        isFnOs: false,
        message: `OpenWrt ubus 连接成功（${snap.system?.hostname || host.name}）`,
        testedAt: Date.now(),
      };
    }

    const raw = await runControlledProbe(host);
    const parsed = parseProbeOutput(raw);
    const extras: string[] = [];
    if (parsed.isFnOs) extras.push('检测到飞牛 fnOS');
    if (parsed.dockerAvailable) extras.push('检测到 Docker');
    return {
      ok: true,
      transport: host.transport,
      latencyMs: Date.now() - startedAt,
      hostname: parsed.hostname,
      os: parsed.os,
      dockerAvailable: parsed.dockerAvailable,
      isFnOs: parsed.isFnOs,
      message: `${host.transport === 'ssh' ? 'SSH 连接与主机密钥校验通过' : '本机采集正常'}${extras.length ? `（${extras.join(' · ')}）` : ''}`,
      testedAt: Date.now(),
    };
  } catch (error) {
    return {
      ok: false,
      transport: host.transport,
      latencyMs: Date.now() - startedAt,
      hostname: null,
      os: null,
      dockerAvailable: null,
      isFnOs: null,
      message: error instanceof Error ? error.message : '连接测试失败',
      testedAt: Date.now(),
    };
  }
}
