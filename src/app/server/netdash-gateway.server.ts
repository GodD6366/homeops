import { randomUUID } from 'node:crypto';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { invalidateNetDashCache, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import {
  getNetDashRecoveryStatus,
  recordNetDashOperation,
  updateNetDashOperation,
} from '@/app/server/netdash-recovery.server';
import {
  assessFirewallRuleWarnings,
  assessLanWarnings,
  assessWanWarnings,
  computeDhcpPoolRange,
  DEFAULT_ROLLBACK_TIMEOUT_SEC,
  dhcpUpdateSchema,
  diffDhcpConfig,
  diffFirewallRuleItem,
  diffLanConfig,
  diffLeaseItem,
  diffPortForwardItem,
  diffWanConfig,
  firewallRuleInputSchema,
  isHostInSubnet,
  isValidUciIdentifier,
  lanUpdateSchema,
  MAX_ROLLBACK_TIMEOUT_SEC,
  MIN_ROLLBACK_TIMEOUT_SEC,
  normalizeAddressFamily,
  normalizeDhcpv6Mode,
  normalizeFirewallProto,
  normalizeFirewallTarget,
  normalizeRedirectProto,
  normalizeUnicastMac,
  normalizeWanProto,
  portForwardInputSchema,
  reasonSchema,
  rollbackTimeoutSchema,
  snapshotDomainsSchema,
  staticLeaseInputSchema,
  summarizeSnapshot,
  validateZoneName,
  wanUpdateSchema,
} from '@/app/server/netdash-gateway.validation';
import { getRepositories } from '@/app/server/repositories';

import type { OpenWrtUbusCall, OpenWrtUbusRequest } from '@/app/server/netdash-openwrt.server';
import type { JsonValue } from '@/app/server/repositories/types';
import type {
  GatewayDhcpConfig,
  GatewayDhcpUpdateInput,
  GatewayDiffEntry,
  GatewayDynamicLease,
  GatewayFirewallRule,
  GatewayFirewallRuleInput,
  GatewayFirewallZone,
  GatewayLanConfig,
  GatewayLanUpdateInput,
  GatewayMutationResult,
  GatewayOverviewResponse,
  GatewayPendingChangesInfo,
  GatewayPendingTransaction,
  GatewayPortForward,
  GatewayPortForwardInput,
  GatewayProbeResult,
  GatewaySnapshotData,
  GatewaySnapshotRecord,
  GatewaySnapshotSummary,
  GatewayStaticLease,
  GatewayStaticLeaseInput,
  GatewaySystemSummary,
  GatewayWanConfig,
  GatewayWanUpdateInput,
  InterfaceRuntimeStatus,
  SnapshotDomain,
} from '@/app/types/netdash-gateway.type';

/**
 * OpenWrt 统一网关配置服务端模块。
 *
 * 安全边界：
 * 1. 仅允许调用受限白名单 ubus RPC（network / dhcp / firewall 三套 UCI、接口状态/重拨、DHCP 租约、system 状态/重启），
 *    严格禁止任何 `file.exec`、`rc` 或非白名单 UCI 配置访问。
 * 2. 所有写操作串行加锁，写前校验 `uci.changes` 避免与 LuCI 未提交修改冲突，写前自动落库脱敏快照。
 * 3. 所有 UCI 变更一律通过 `uci.apply({ rollback: true, timeout })` 暂态生效，需管理员显式 `uci.confirm` 确认，
 *    若连接异常或超时未确认，OpenWrt `rpcd` 自动回滚恢复网络。
 * 4. 绝不回传、日志打印或快照存储 PPPoE 密码明文。
 */

const SNAPSHOTS_CONFIG_KEY = 'openwrt-gateway-snapshots';
const PENDING_TX_CONFIG_KEY = 'openwrt-gateway-pending-tx';
const MAX_SNAPSHOTS = 20;
const ALLOWED_UCI_CONFIGS = new Set(['network', 'dhcp', 'firewall']);
const ALLOWED_UCI_METHODS = new Set(['get', 'add', 'set', 'delete', 'changes', 'revert', 'apply', 'confirm', 'rollback']);
const ALLOWED_SYSTEM_METHODS = new Set(['board', 'info', 'reboot']);
const ALLOWED_WAN_METHODS = new Set(['status', 'up', 'renew']);

const REDIRECT_KNOWN_KEYS = new Set([
  '.anonymous', '.type', '.name', '.index',
  'name', 'enabled', 'src', 'dest', 'proto', 'src_dport', 'dest_ip', 'dest_port', 'target', 'reflection', 'family',
]);

const RULE_KNOWN_KEYS = new Set([
  '.anonymous', '.type', '.name', '.index',
  'name', 'enabled', 'src', 'dest', 'proto', 'family', 'src_ip', 'src_port', 'dest_ip', 'dest_port', 'target',
]);

export class GatewayError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

interface GatewayRuntimeLock {
  writeLock: Promise<void>;
}

const globalForGateway = globalThis as typeof globalThis & {
  openwrtGatewayRuntime?: GatewayRuntimeLock;
};

function getGatewayRuntime(): GatewayRuntimeLock {
  globalForGateway.openwrtGatewayRuntime ??= { writeLock: Promise.resolve() };
  return globalForGateway.openwrtGatewayRuntime;
}

async function withWriteLock<T>(task: () => Promise<T>): Promise<T> {
  const runtime = getGatewayRuntime();
  let release!: () => void;
  const previous = runtime.writeLock;
  runtime.writeLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return await task();
  } finally {
    release();
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => asString(item).split(/\s+/)).filter(Boolean);
  }
  const text = asString(value);
  return text ? text.split(/\s+/).filter(Boolean) : [];
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asBool(value: unknown, defaultValue: boolean): boolean {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  const lower = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(lower)) return true;
  if (['0', 'false', 'no', 'off'].includes(lower)) return false;
  return defaultValue;
}

/** 校验并执行受限白名单 ubus RPC，杜绝任意命令或越权配置访问。 */
function assertAllowedUbusRequest(req: OpenWrtUbusRequest): void {
  if (req.object === 'uci') {
    if (!ALLOWED_UCI_METHODS.has(req.method)) {
      throw new GatewayError(403, `拒绝调用非白名单 uci 方法：${req.method}`);
    }
    const config = req.args?.config;
    if (config !== undefined && (typeof config !== 'string' || !ALLOWED_UCI_CONFIGS.has(config))) {
      throw new GatewayError(403, `拒绝访问非白名单 UCI 配置：${String(config)}`);
    }
    return;
  }
  if (req.object === 'network.interface' && req.method === 'dump') return;
  if (req.object === 'luci-rpc' && req.method === 'getDHCPLeases') return;
  if (req.object === 'system' && ALLOWED_SYSTEM_METHODS.has(req.method)) return;
  if (req.object.startsWith('network.interface.')) {
    const iface = req.object.slice('network.interface.'.length);
    if (isValidUciIdentifier(iface) && iface !== 'loopback' && iface !== 'lan' && ALLOWED_WAN_METHODS.has(req.method)) {
      return;
    }
  }
  throw new GatewayError(403, `拒绝调用非白名单 OpenWrt RPC：${req.object}.${req.method}`);
}

async function callRestrictedOpenWrt<T>(
  runner: (
    call: OpenWrtUbusCall,
    batchCall: (calls: OpenWrtUbusRequest[]) => Promise<Record<string, unknown>[]>,
  ) => Promise<T>,
): Promise<T> {
  return executeOpenWrtUbus(async (rawCall, _state, rawBatch) => {
    const guardedCall: OpenWrtUbusCall = (req) => {
      assertAllowedUbusRequest(req);
      return rawCall(req);
    };
    const guardedBatch = (calls: OpenWrtUbusRequest[]) => {
      for (const req of calls) assertAllowedUbusRequest(req);
      return rawBatch(calls);
    };
    return runner(guardedCall, guardedBatch);
  });
}

function mapUbusError(error: unknown, fallback: string): GatewayError {
  if (error instanceof GatewayError) return error;
  const ubusCode = (error as { ubusCode?: number } | null)?.ubusCode;
  if (ubusCode === 6 || ubusCode === 5) {
    return new GatewayError(
      502,
      'OpenWrt 拒绝访问该 RPC（权限不足或会话失效）。请检查路由器 /usr/share/rpcd/acl.d/homeops-gateway.json 权限配置。',
      'UBUS_PERMISSION_DENIED',
    );
  }
  if (ubusCode === 4) {
    return new GatewayError(404, 'OpenWrt 目标对象、配置节或待确认事务不存在（可能已被修改或超时自动回滚）', 'UBUS_NOT_FOUND');
  }
  const message = error instanceof Error && error.message ? error.message : fallback;
  return new GatewayError(502, message, 'UBUS_ERROR');
}

interface UciSectionRow {
  id: string;
  type: string;
  index: number;
  raw: Record<string, unknown>;
}

function parseUciSections(payload: Record<string, unknown>): UciSectionRow[] {
  const values = asRecord(payload.values);
  const rows: UciSectionRow[] = [];
  for (const [key, item] of Object.entries(values)) {
    const raw = asRecord(item);
    const type = asString(raw['.type']);
    const id = asString(raw['.name']) || key;
    if (!type || !id) continue;
    rows.push({
      id,
      type,
      index: asNumber(raw['.index']) ?? Number.MAX_SAFE_INTEGER,
      raw,
    });
  }
  rows.sort((a, b) => a.index - b.index);
  return rows;
}

function parseRuntimeInterfaces(dumpPayload: Record<string, unknown>): Map<string, InterfaceRuntimeStatus> {
  const map = new Map<string, InterfaceRuntimeStatus>();
  for (const item of asArray(dumpPayload.interface)) {
    const row = asRecord(item);
    const iface = asString(row.interface);
    if (!iface) continue;
    const ipv4Addresses = asArray(row['ipv4-address'])
      .map((entry) => {
        const rec = asRecord(entry);
        const address = asString(rec.address);
        const mask = asNumber(rec.mask) ?? 32;
        return address ? { address, mask } : null;
      })
      .filter((entry): entry is { address: string; mask: number } => entry !== null);
    const ipv6Addresses = asArray(row['ipv6-address'])
      .map((entry) => {
        const rec = asRecord(entry);
        const address = asString(rec.address);
        const mask = asNumber(rec.mask) ?? 64;
        return address ? { address, mask } : null;
      })
      .filter((entry): entry is { address: string; mask: number } => entry !== null);

    let gateway = '';
    for (const routeItem of asArray(row.route)) {
      const route = asRecord(routeItem);
      const target = asString(route.target);
      const mask = asNumber(route.mask);
      const nexthop = asString(route.nexthop);
      if ((target === '0.0.0.0' || target === '') && mask === 0 && nexthop) {
        gateway = nexthop;
        break;
      }
    }

    const errors = asArray(row.errors)
      .map((err) => asString(asRecord(err).code))
      .filter(Boolean);

    map.set(iface, {
      interface: iface,
      up: row.up === true,
      pending: row.pending === true,
      available: row.available !== false,
      proto: asString(row.proto),
      device: asString(row.device),
      l3Device: asString(row.l3_device),
      uptime: asNumber(row.uptime),
      ipv4Addresses,
      ipv6Addresses,
      gateway,
      dnsServers: asStringList(row['dns-server']),
      errors,
    });
  }
  return map;
}

function parseSystemSummary(board: Record<string, unknown>, info: Record<string, unknown>): GatewaySystemSummary {
  const release = asRecord(board.release);
  const memory = asRecord(info.memory);
  const rawLoad = asArray(info.load).map((item) => asNumber(item)).filter((n): n is number => n !== null);
  const loadAverage = rawLoad.map((n) => Number((n / 65536).toFixed(2)));
  return {
    hostname: asString(board.hostname) || 'OpenWrt',
    model: asString(board.model) || asString(board.system) || '未知设备',
    release: asString(release.description) || asString(release.version) || 'OpenWrt',
    uptimeSeconds: asNumber(info.uptime),
    loadAverage,
    memoryTotalBytes: asNumber(memory.total),
    memoryAvailableBytes: asNumber(memory.available) ?? asNumber(memory.free),
  };
}

function parseDynamicLeases(payload: Record<string, unknown>): GatewayDynamicLease[] {
  const leases: GatewayDynamicLease[] = [];
  for (const item of asArray(payload.dhcp_leases)) {
    const row = asRecord(item);
    const mac = normalizeUnicastMac(asString(row.macaddr)) ?? asString(row.macaddr).toUpperCase();
    const ip = asString(row.ipaddr);
    if (!mac && !ip) continue;
    const rawHostname = asString(row.hostname);
    leases.push({
      hostname: rawHostname && rawHostname !== '*' ? rawHostname : '',
      mac,
      ip,
      expiresInSec: asNumber(row.expires),
    });
  }
  return leases;
}

function parseFirewallZones(firewallSections: UciSectionRow[]): GatewayFirewallZone[] {
  return firewallSections
    .filter((row) => row.type === 'zone' && asString(row.raw.name))
    .map((row) => ({
      id: row.id,
      name: asString(row.raw.name),
      networks: asStringList(row.raw.network),
      input: asString(row.raw.input).toUpperCase() || 'ACCEPT',
      output: asString(row.raw.output).toUpperCase() || 'ACCEPT',
      forward: asString(row.raw.forward).toUpperCase() || 'REJECT',
      masq: asBool(row.raw.masq, false),
    }));
}

function resolveWanInterfaces(networkSections: UciSectionRow[], zones: GatewayFirewallZone[]): string[] {
  const interfaceRows = networkSections.filter((row) => row.type === 'interface');
  const existingNames = new Set(interfaceRows.map((row) => row.id));
  const wanZoneNetworks = zones
    .filter((zone) => zone.name.toLowerCase() === 'wan')
    .flatMap((zone) => zone.networks);

  const candidates = new Set<string>();
  for (const name of wanZoneNetworks) {
    if (existingNames.has(name) && name !== 'lan' && name !== 'loopback') {
      candidates.add(name);
    }
  }
  for (const row of interfaceRows) {
    if (row.id === 'wan' || row.id.startsWith('wan')) {
      if (row.id !== 'wan6') candidates.add(row.id);
    }
  }
  if (candidates.size === 0) {
    for (const row of interfaceRows) {
      if (row.id !== 'lan' && row.id !== 'loopback' && asString(row.raw.proto) !== 'none') {
        candidates.add(row.id);
      }
    }
  }
  const ordered = [...candidates];
  ordered.sort((a, b) => (a === 'wan' ? -1 : b === 'wan' ? 1 : a.localeCompare(b)));
  return ordered;
}

function parseWanConfig(
  networkSections: UciSectionRow[],
  wanSectionName: string,
  runtimeMap: Map<string, InterfaceRuntimeStatus>,
): GatewayWanConfig | null {
  const row = networkSections.find((item) => item.type === 'interface' && item.id === wanSectionName);
  if (!row) return null;
  const rawProto = asString(row.raw.proto) || 'dhcp';
  const rawIpv6 = asString(row.raw.ipv6);
  const ipv6: GatewayWanConfig['ipv6'] = rawIpv6 === 'auto' || rawIpv6 === '1' || rawIpv6 === '0' ? rawIpv6 : '';
  return {
    section: row.id,
    proto: normalizeWanProto(rawProto),
    rawProto,
    device: asString(row.raw.device) || asString(row.raw.ifname),
    peerdns: asBool(row.raw.peerdns, true),
    dns: asStringList(row.raw.dns),
    mtu: asNumber(row.raw.mtu),
    metric: asNumber(row.raw.metric),
    ipv6,
    disabled: asBool(row.raw.disabled, false),
    ipaddr: asString(row.raw.ipaddr),
    netmask: asString(row.raw.netmask),
    gateway: asString(row.raw.gateway),
    username: asString(row.raw.username),
    // 严格脱敏：仅告知是否已配置密码，绝不返回明文
    hasPassword: asString(row.raw.password).length > 0,
    keepalive: asString(row.raw.keepalive),
    hostname: asString(row.raw.hostname),
    runtime: runtimeMap.get(row.id) ?? null,
  };
}

function parseLanConfig(
  networkSections: UciSectionRow[],
  runtimeMap: Map<string, InterfaceRuntimeStatus>,
): GatewayLanConfig | null {
  const row = networkSections.find((item) => item.type === 'interface' && item.id === 'lan');
  if (!row) return null;
  return {
    section: row.id,
    proto: asString(row.raw.proto) || 'static',
    device: asString(row.raw.device) || asString(row.raw.ifname),
    ipaddr: asString(row.raw.ipaddr),
    netmask: asString(row.raw.netmask) || '255.255.255.0',
    gateway: asString(row.raw.gateway),
    dns: asStringList(row.raw.dns),
    mtu: asNumber(row.raw.mtu),
    ip6assign: asNumber(row.raw.ip6assign),
    delegate: asBool(row.raw.delegate, true),
    runtime: runtimeMap.get(row.id) ?? null,
  };
}

function parseDhcpConfig(dhcpSections: UciSectionRow[], lan: GatewayLanConfig | null): GatewayDhcpConfig | null {
  const lanDhcp = dhcpSections.find((item) => item.type === 'dhcp' && (item.id === 'lan' || asString(item.raw.interface) === 'lan'));
  if (!lanDhcp) return null;
  const dnsmasq = dhcpSections.find((item) => item.type === 'dnsmasq');
  const start = asNumber(lanDhcp.raw.start) ?? 100;
  const limit = asNumber(lanDhcp.raw.limit) ?? 150;
  const leasetime = asString(lanDhcp.raw.leasetime) || '12h';
  const rawOptions = Array.isArray(lanDhcp.raw.dhcp_option)
    ? lanDhcp.raw.dhcp_option.map((entry) => asString(entry)).filter(Boolean)
    : asString(lanDhcp.raw.dhcp_option)
      ? [asString(lanDhcp.raw.dhcp_option)]
      : [];

  return {
    section: lanDhcp.id,
    interface: asString(lanDhcp.raw.interface) || 'lan',
    ignore: asBool(lanDhcp.raw.ignore, false),
    start,
    limit,
    leasetime,
    force: asBool(lanDhcp.raw.force, false),
    dynamicdhcp: asBool(lanDhcp.raw.dynamicdhcp, true),
    dhcpv6: normalizeDhcpv6Mode(asString(lanDhcp.raw.dhcpv6)),
    ra: normalizeDhcpv6Mode(asString(lanDhcp.raw.ra)),
    raSlaac: asBool(lanDhcp.raw.ra_slaac, true),
    dhcpOptions: rawOptions,
    dnsmasqSection: dnsmasq?.id ?? '',
    localDomain: dnsmasq ? asString(dnsmasq.raw.domain) : '',
    rebindProtection: dnsmasq ? asBool(dnsmasq.raw.rebind_protection, true) : true,
    poolRange: lan ? computeDhcpPoolRange(lan.ipaddr, lan.netmask, start, limit) : null,
  };
}

function parseStaticLeases(dhcpSections: UciSectionRow[]): GatewayStaticLease[] {
  return dhcpSections
    .filter((row) => row.type === 'host')
    .map((row) => {
      const macs = asStringList(row.raw.mac).map((item) => item.toUpperCase());
      return {
        id: row.id,
        name: asString(row.raw.name),
        mac: macs[0] ?? '',
        macs,
        ip: asString(row.raw.ip),
        leasetime: asString(row.raw.leasetime),
        dns: asBool(row.raw.dns, true),
        tag: asString(row.raw.tag),
      };
    });
}

function parsePortForwards(firewallSections: UciSectionRow[]): GatewayPortForward[] {
  return firewallSections
    .filter((row) => row.type === 'redirect')
    .map((row) => {
      const hasAdvancedFields = Object.keys(row.raw).some((key) => !REDIRECT_KNOWN_KEYS.has(key));
      return {
        id: row.id,
        name: asString(row.raw.name) || '端口转发',
        enabled: asBool(row.raw.enabled, true),
        src: asString(row.raw.src) || 'wan',
        dest: asString(row.raw.dest) || 'lan',
        proto: normalizeRedirectProto(asStringList(row.raw.proto).join(' ')),
        srcDport: asString(row.raw.src_dport),
        destIp: asString(row.raw.dest_ip),
        destPort: asString(row.raw.dest_port),
        target: asString(row.raw.target).toUpperCase() || 'DNAT',
        reflection: asBool(row.raw.reflection, true),
        family: normalizeAddressFamily(asString(row.raw.family)),
        hasAdvancedFields,
      };
    });
}

function parseFirewallRules(firewallSections: UciSectionRow[]): GatewayFirewallRule[] {
  return firewallSections
    .filter((row) => row.type === 'rule')
    .map((row) => {
      const rawTarget = asString(row.raw.target).toUpperCase() || 'ACCEPT';
      const hasAdvancedFields = Object.keys(row.raw).some((key) => !RULE_KNOWN_KEYS.has(key))
        || !['ACCEPT', 'REJECT', 'DROP'].includes(rawTarget);
      return {
        id: row.id,
        name: asString(row.raw.name) || '防火墙规则',
        enabled: asBool(row.raw.enabled, true),
        src: asString(row.raw.src),
        dest: asString(row.raw.dest),
        proto: normalizeFirewallProto(asStringList(row.raw.proto).join(' ')),
        family: normalizeAddressFamily(asString(row.raw.family)),
        srcIp: asStringList(row.raw.src_ip).join(' '),
        srcPort: asStringList(row.raw.src_port).join(' '),
        destIp: asStringList(row.raw.dest_ip).join(' '),
        destPort: asStringList(row.raw.dest_port).join(' '),
        target: normalizeFirewallTarget(rawTarget),
        hasAdvancedFields,
        rawTarget,
      };
    });
}

function countChanges(payload: Record<string, unknown>, config: string): number {
  const changes = asRecord(payload.changes);
  return asArray(changes[config]).length;
}

// ---- 本地持久化快照与待确认事务 ----

async function readStoredSnapshots(): Promise<GatewaySnapshotRecord[]> {
  try {
    const raw = await getRepositories().netdash.getConfigJson(SNAPSHOTS_CONFIG_KEY);
    if (!Array.isArray(raw)) return [];
    const records: GatewaySnapshotRecord[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const candidate = item as unknown as GatewaySnapshotRecord;
      if (typeof candidate.id === 'string' && candidate.data && typeof candidate.createdAt === 'number') {
        records.push(candidate);
      }
      if (records.length >= MAX_SNAPSHOTS) break;
    }
    return records;
  } catch (error) {
    console.error('读取 OpenWrt 网关快照失败:', error);
    return [];
  }
}

async function saveStoredSnapshots(records: GatewaySnapshotRecord[]): Promise<void> {
  const trimmed = records.slice(0, MAX_SNAPSHOTS);
  await getRepositories().netdash.upsertConfigJson(SNAPSHOTS_CONFIG_KEY, trimmed as unknown as JsonValue);
}

function toSnapshotSummary(record: GatewaySnapshotRecord): GatewaySnapshotSummary {
  return {
    id: record.id,
    createdAt: record.createdAt,
    kind: record.kind,
    actor: record.actor,
    label: record.label,
    reason: record.reason,
    domains: record.domains,
    summary: record.summary,
  };
}

async function readStoredPendingTx(): Promise<GatewayPendingTransaction | null> {
  try {
    const raw = await getRepositories().netdash.getConfigJson(PENDING_TX_CONFIG_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const tx = raw as unknown as GatewayPendingTransaction;
    if (typeof tx.txId !== 'string' || typeof tx.expiresAt !== 'number') return null;
    return tx;
  } catch (error) {
    console.error('读取待确认网关事务失败:', error);
    return null;
  }
}

async function saveStoredPendingTx(tx: GatewayPendingTransaction | null): Promise<void> {
  await getRepositories().netdash.upsertConfigJson(PENDING_TX_CONFIG_KEY, (tx ?? {}) as unknown as JsonValue);
}

/** 清理已过期且超过宽限期的待确认事务，并更新对应审计日志为已自动回滚。 */
async function reconcilePendingTx(now = Date.now()): Promise<{
  active: GatewayPendingTransaction | null;
  expiredTx: GatewayPendingTransaction | null;
}> {
  const stored = await readStoredPendingTx();
  if (!stored) return { active: null, expiredTx: null };
  // 留 5 秒宽限应对时钟微差
  if (now > stored.expiresAt + 5_000) {
    await saveStoredPendingTx(null);
    if (stored.operationId) {
      await updateNetDashOperation(stored.operationId, {
        status: 'failed',
        completedAt: now,
        error: `超过 ${stored.timeoutSec} 秒未确认，OpenWrt 已自动回滚该次变更`,
      }).catch(() => {});
    }
    return { active: null, expiredTx: stored };
  }
  return { active: stored, expiredTx: null };
}

interface RawRouterSnapshot {
  system: GatewaySystemSummary;
  networkSections: UciSectionRow[];
  dhcpSections: UciSectionRow[];
  firewallSections: UciSectionRow[];
  runtimeMap: Map<string, InterfaceRuntimeStatus>;
  dynamicLeases: GatewayDynamicLease[];
  pendingChanges: GatewayPendingChangesInfo;
  wanInterfaces: string[];
  wan: GatewayWanConfig | null;
  lan: GatewayLanConfig | null;
  dhcp: GatewayDhcpConfig | null;
  leases: GatewayStaticLease[];
  zones: GatewayFirewallZone[];
  forwards: GatewayPortForward[];
  firewallRules: GatewayFirewallRule[];
  warnings: string[];
}

async function assertOpenWrtSource(): Promise<void> {
  await applyAppConfigEnvOverrides();
  const config = await getNetDashConfig();
  if (config.routerSource !== 'openwrt') {
    throw new GatewayError(409, '当前主路由数据源并非 OpenWrt，OpenWrt 统一网关配置暂不可用');
  }
}

async function fetchRouterSnapshot(preferredWanSection?: string): Promise<RawRouterSnapshot> {
  try {
    const warnings: string[] = [];
    const {
      networkRes,
      dhcpRes,
      firewallRes,
      changesNetRes,
      changesDhcpRes,
      changesFwRes,
      ifaceDumpRes,
      leasesRes,
      boardRes,
      infoRes,
    } = await callRestrictedOpenWrt(async (call, batchCall) => {
      const coreResults = await batchCall([
        { object: 'uci', method: 'get', args: { config: 'network' } },
        { object: 'uci', method: 'get', args: { config: 'dhcp' } },
        { object: 'uci', method: 'get', args: { config: 'firewall' } },
        { object: 'uci', method: 'changes', args: { config: 'network' }, allowErrorCodes: [4] },
        { object: 'uci', method: 'changes', args: { config: 'dhcp' }, allowErrorCodes: [4] },
        { object: 'uci', method: 'changes', args: { config: 'firewall' }, allowErrorCodes: [4] },
        { object: 'system', method: 'board' },
        { object: 'system', method: 'info' },
      ]);

      // 运行态接口与动态租约单独容错，不因某一项缺失阻塞核心配置读写
      const [dumpResult, leaseResult] = await Promise.all([
        call({ object: 'network.interface', method: 'dump' }).catch(() => {
          warnings.push('未能读取实时接口运行态（network.interface.dump），仅展示 UCI 配置');
          return {};
        }),
        call({ object: 'luci-rpc', method: 'getDHCPLeases' }).catch(() => {
          warnings.push('未能读取动态 DHCP 租约（luci-rpc.getDHCPLeases）');
          return {};
        }),
      ]);

      return {
        networkRes: coreResults[0],
        dhcpRes: coreResults[1],
        firewallRes: coreResults[2],
        changesNetRes: coreResults[3],
        changesDhcpRes: coreResults[4],
        changesFwRes: coreResults[5],
        boardRes: coreResults[6],
        infoRes: coreResults[7],
        ifaceDumpRes: dumpResult,
        leasesRes: leaseResult,
      };
    });

    const networkSections = parseUciSections(networkRes);
    const dhcpSections = parseUciSections(dhcpRes);
    const firewallSections = parseUciSections(firewallRes);
    const runtimeMap = parseRuntimeInterfaces(ifaceDumpRes);
    const zones = parseFirewallZones(firewallSections);
    const wanInterfaces = resolveWanInterfaces(networkSections, zones);
    const targetWan = preferredWanSection && wanInterfaces.includes(preferredWanSection)
      ? preferredWanSection
      : (wanInterfaces[0] ?? 'wan');

    const wan = parseWanConfig(networkSections, targetWan, runtimeMap);
    const lan = parseLanConfig(networkSections, runtimeMap);
    const dhcp = parseDhcpConfig(dhcpSections, lan);
    const leases = parseStaticLeases(dhcpSections);
    const forwards = parsePortForwards(firewallSections);
    const firewallRules = parseFirewallRules(firewallSections);
    const dynamicLeases = parseDynamicLeases(leasesRes);
    const system = parseSystemSummary(boardRes, infoRes);

    const netCount = countChanges(changesNetRes, 'network');
    const dhcpCount = countChanges(changesDhcpRes, 'dhcp');
    const fwCount = countChanges(changesFwRes, 'firewall');

    return {
      system,
      networkSections,
      dhcpSections,
      firewallSections,
      runtimeMap,
      dynamicLeases,
      pendingChanges: {
        network: netCount,
        dhcp: dhcpCount,
        firewall: fwCount,
        hasExternalPending: netCount + dhcpCount + fwCount > 0,
      },
      wanInterfaces,
      wan,
      lan,
      dhcp,
      leases,
      zones,
      forwards,
      firewallRules,
      warnings,
    };
  } catch (error) {
    throw mapUbusError(error, '无法读取 OpenWrt 网关配置');
  }
}

function buildSnapshotData(raw: RawRouterSnapshot): GatewaySnapshotData {
  if (!raw.wan || !raw.lan || !raw.dhcp) {
    throw new GatewayError(502, '路由器缺少基础 WAN / LAN / DHCP 配置节，无法生成快照');
  }
  return {
    wan: {
      section: raw.wan.section,
      proto: raw.wan.proto,
      rawProto: raw.wan.rawProto,
      device: raw.wan.device,
      peerdns: raw.wan.peerdns,
      dns: raw.wan.dns,
      mtu: raw.wan.mtu,
      metric: raw.wan.metric,
      ipv6: raw.wan.ipv6,
      disabled: raw.wan.disabled,
      ipaddr: raw.wan.ipaddr,
      netmask: raw.wan.netmask,
      gateway: raw.wan.gateway,
      username: raw.wan.username,
      hasPassword: raw.wan.hasPassword,
      keepalive: raw.wan.keepalive,
      hostname: raw.wan.hostname,
    },
    lan: {
      section: raw.lan.section,
      proto: raw.lan.proto,
      device: raw.lan.device,
      ipaddr: raw.lan.ipaddr,
      netmask: raw.lan.netmask,
      gateway: raw.lan.gateway,
      dns: raw.lan.dns,
      mtu: raw.lan.mtu,
      ip6assign: raw.lan.ip6assign,
      delegate: raw.lan.delegate,
    },
    dhcp: {
      section: raw.dhcp.section,
      interface: raw.dhcp.interface,
      ignore: raw.dhcp.ignore,
      start: raw.dhcp.start,
      limit: raw.dhcp.limit,
      leasetime: raw.dhcp.leasetime,
      force: raw.dhcp.force,
      dynamicdhcp: raw.dhcp.dynamicdhcp,
      dhcpv6: raw.dhcp.dhcpv6,
      ra: raw.dhcp.ra,
      raSlaac: raw.dhcp.raSlaac,
      dhcpOptions: raw.dhcp.dhcpOptions,
      dnsmasqSection: raw.dhcp.dnsmasqSection,
      localDomain: raw.dhcp.localDomain,
      rebindProtection: raw.dhcp.rebindProtection,
    },
    leases: raw.leases,
    forwards: raw.forwards,
    firewall: raw.firewallRules,
  };
}

async function createSnapshotRecord(
  raw: RawRouterSnapshot,
  input: { kind: 'manual' | 'pre-change'; actor: string; label: string; reason: string; domains: SnapshotDomain[] },
): Promise<GatewaySnapshotRecord> {
  const data = buildSnapshotData(raw);
  const record: GatewaySnapshotRecord = {
    id: `snap-${Date.now()}-${randomUUID().slice(0, 8)}`,
    createdAt: Date.now(),
    kind: input.kind,
    actor: input.actor,
    label: input.label.slice(0, 80),
    reason: input.reason.slice(0, 300),
    domains: input.domains,
    summary: summarizeSnapshot(data),
    data,
  };
  const existing = await readStoredSnapshots();
  await saveStoredSnapshots([record, ...existing]);
  return record;
}

/** 根据新旧值构造安全的 UCI set / delete 批处理指令。 */
interface UciOptionPlan {
  config: 'network' | 'dhcp' | 'firewall';
  section: string;
  setValues: Record<string, string | string[]>;
  deleteOptions: string[];
}

function buildOptionDiffRequests(plan: UciOptionPlan): OpenWrtUbusRequest[] {
  const requests: OpenWrtUbusRequest[] = [];
  if (Object.keys(plan.setValues).length > 0) {
    requests.push({
      object: 'uci',
      method: 'set',
      args: { config: plan.config, section: plan.section, values: plan.setValues },
    });
  }
  for (const option of plan.deleteOptions) {
    requests.push({
      object: 'uci',
      method: 'delete',
      args: { config: plan.config, section: plan.section, option },
      allowErrorCodes: [4],
    });
  }
  return requests;
}

function planWanUci(currentRow: UciSectionRow, input: GatewayWanUpdateInput): UciOptionPlan {
  const setValues: Record<string, string | string[]> = {
    proto: input.proto,
    peerdns: input.peerdns ? '1' : '0',
    disabled: input.disabled ? '1' : '0',
  };
  const deleteOptions: string[] = [];

  const setOrDelete = (key: string, value: string | string[] | null | undefined) => {
    const hasOld = currentRow.raw[key] !== undefined && currentRow.raw[key] !== '';
    if (Array.isArray(value)) {
      if (value.length > 0) setValues[key] = value;
      else if (hasOld) deleteOptions.push(key);
      return;
    }
    if (value !== null && value !== undefined && value !== '') {
      setValues[key] = value;
    } else if (hasOld) {
      deleteOptions.push(key);
    }
  };

  if (input.device && input.device.trim()) {
    setValues.device = input.device.trim();
  }
  setOrDelete('dns', input.dns);
  setOrDelete('mtu', input.mtu != null ? String(input.mtu) : null);
  setOrDelete('metric', input.metric != null ? String(input.metric) : null);
  setOrDelete('ipv6', input.ipv6 || null);

  if (input.proto === 'static') {
    setOrDelete('ipaddr', input.ipaddr ?? '');
    setOrDelete('netmask', input.netmask ?? '');
    setOrDelete('gateway', input.gateway ?? '');
    setOrDelete('username', null);
    setOrDelete('keepalive', null);
    setOrDelete('hostname', null);
  } else if (input.proto === 'pppoe') {
    setOrDelete('username', input.username ?? '');
    // 只有显式传入非空密码时才覆盖，留空保持路由器原密码不变
    if (input.password && input.password.length > 0) {
      setValues.password = input.password;
    }
    setOrDelete('keepalive', input.keepalive ?? '');
    setOrDelete('ipaddr', null);
    setOrDelete('netmask', null);
    setOrDelete('gateway', null);
    setOrDelete('hostname', null);
  } else {
    setOrDelete('hostname', input.hostname ?? '');
    setOrDelete('ipaddr', null);
    setOrDelete('netmask', null);
    setOrDelete('gateway', null);
    setOrDelete('username', null);
    setOrDelete('keepalive', null);
  }

  return { config: 'network', section: currentRow.id, setValues, deleteOptions };
}

function planLanUci(currentRow: UciSectionRow, input: GatewayLanUpdateInput): UciOptionPlan {
  const setValues: Record<string, string | string[]> = {
    proto: 'static',
    ipaddr: input.ipaddr,
    netmask: input.netmask,
    delegate: input.delegate ? '1' : '0',
  };
  const deleteOptions: string[] = [];
  const setOrDelete = (key: string, value: string | string[] | null | undefined) => {
    const hasOld = currentRow.raw[key] !== undefined && currentRow.raw[key] !== '';
    if (Array.isArray(value)) {
      if (value.length > 0) setValues[key] = value;
      else if (hasOld) deleteOptions.push(key);
      return;
    }
    if (value !== null && value !== undefined && value !== '') setValues[key] = value;
    else if (hasOld) deleteOptions.push(key);
  };
  setOrDelete('gateway', input.gateway ?? '');
  setOrDelete('dns', input.dns);
  setOrDelete('mtu', input.mtu != null ? String(input.mtu) : null);
  setOrDelete('ip6assign', input.ip6assign != null && input.ip6assign > 0 ? String(input.ip6assign) : null);
  return { config: 'network', section: currentRow.id, setValues, deleteOptions };
}

function planDhcpUci(
  currentRow: UciSectionRow,
  dnsmasqRow: UciSectionRow | undefined,
  input: GatewayDhcpUpdateInput,
): UciOptionPlan[] {
  const setValues: Record<string, string | string[]> = {
    ignore: input.ignore ? '1' : '0',
    start: String(input.start),
    limit: String(input.limit),
    leasetime: input.leasetime,
    force: input.force ? '1' : '0',
    dynamicdhcp: input.dynamicdhcp ? '1' : '0',
    dhcpv6: input.dhcpv6,
    ra: input.ra,
    ra_slaac: input.raSlaac ? '1' : '0',
  };
  const deleteOptions: string[] = [];
  const hasOldOpt = currentRow.raw.dhcp_option !== undefined;
  if (input.dhcpOptions.length > 0) {
    setValues.dhcp_option = input.dhcpOptions;
  } else if (hasOldOpt) {
    deleteOptions.push('dhcp_option');
  }
  const plans: UciOptionPlan[] = [{ config: 'dhcp', section: currentRow.id, setValues, deleteOptions }];

  if (dnsmasqRow && input.localDomain !== undefined) {
    const trimmedDomain = input.localDomain.trim();
    if (trimmedDomain) {
      plans.push({
        config: 'dhcp',
        section: dnsmasqRow.id,
        setValues: { domain: trimmedDomain, local: `/${trimmedDomain}/` },
        deleteOptions: [],
      });
    } else if (dnsmasqRow.raw.domain !== undefined) {
      plans.push({
        config: 'dhcp',
        section: dnsmasqRow.id,
        setValues: {},
        deleteOptions: ['domain'],
      });
    }
  }
  return plans;
}

function leaseToUciValues(input: GatewayStaticLeaseInput): {
  setValues: Record<string, string>;
  deleteOptions: string[];
} {
  const setValues: Record<string, string> = {
    name: input.name,
    mac: input.mac,
    ip: input.ip,
    dns: input.dns ? '1' : '0',
  };
  const deleteOptions: string[] = [];
  if (input.leasetime) setValues.leasetime = input.leasetime;
  else deleteOptions.push('leasetime');
  return { setValues, deleteOptions };
}

function portForwardToUciValues(input: GatewayPortForwardInput): {
  setValues: Record<string, string>;
  deleteOptions: string[];
} {
  const setValues: Record<string, string> = {
    name: input.name,
    enabled: input.enabled ? '1' : '0',
    src: input.src,
    dest: input.dest,
    proto: input.proto,
    src_dport: input.srcDport,
    dest_ip: input.destIp,
    target: 'DNAT',
    reflection: input.reflection ? '1' : '0',
    family: input.family,
  };
  const deleteOptions: string[] = [];
  if (input.destPort) setValues.dest_port = input.destPort;
  else deleteOptions.push('dest_port');
  return { setValues, deleteOptions };
}

function firewallRuleToUciValues(input: GatewayFirewallRuleInput): {
  setValues: Record<string, string>;
  deleteOptions: string[];
} {
  const setValues: Record<string, string> = {
    name: input.name,
    enabled: input.enabled ? '1' : '0',
    proto: input.proto,
    family: input.family,
    target: input.target,
  };
  const deleteOptions: string[] = [];
  const opt = (key: string, val?: string) => {
    if (val) setValues[key] = val;
    else deleteOptions.push(key);
  };
  opt('src', input.src);
  opt('dest', input.dest);
  opt('src_ip', input.srcIp);
  opt('src_port', input.srcPort);
  opt('dest_ip', input.destIp);
  opt('dest_port', input.destPort);
  return { setValues, deleteOptions };
}

/** 执行受回滚保护的 UCI 事务：检测冲突 → 落库快照 → 暂存修改 → apply(rollback=true) → 记录待确认事务。 */
async function runProtectedUciTransaction(options: {
  actor: string;
  reason: string;
  domain: SnapshotDomain | 'restore';
  snapshotDomains: SnapshotDomain[];
  affectedConfigs: Array<'network' | 'dhcp' | 'firewall'>;
  timeoutSec: number;
  summary: string;
  highRisk: boolean;
  warnings: string[];
  diff: GatewayDiffEntry[];
  raw: RawRouterSnapshot;
  stageMutations: (call: OpenWrtUbusCall, batchCall: (calls: OpenWrtUbusRequest[]) => Promise<Record<string, unknown>[]>) => Promise<void>;
}): Promise<GatewayMutationResult> {
  const { active } = await reconcilePendingTx();
  if (active) {
    throw new GatewayError(
      409,
      `当前存在未确认的配置变更（${active.summary}），请先确认保留或回滚后再进行新的修改`,
      'PENDING_TRANSACTION_EXISTS',
    );
  }

  for (const cfg of options.affectedConfigs) {
    if (options.raw.pendingChanges[cfg] > 0) {
      throw new GatewayError(
        409,
        `OpenWrt 的 ${cfg} 配置存在未提交的挂起变更（可能来自 LuCI），请先在路由器确认或放弃后再操作`,
        'EXTERNAL_UCI_PENDING',
      );
    }
  }

  const snapshot = await createSnapshotRecord(options.raw, {
    kind: 'pre-change',
    actor: options.actor,
    label: `变更前自动快照 · ${options.summary}`,
    reason: options.reason,
    domains: options.snapshotDomains,
  });

  const op = await recordNetDashOperation({
    operation: 'configuration-change',
    actor: options.actor,
    status: 'pending',
    reason: `[网关配置] ${options.summary}：${options.reason}`,
    evidence: [
      `快照 ID：${snapshot.id}`,
      `回滚保护超时：${options.timeoutSec}s`,
      ...options.diff.slice(0, 10).map((d) => `${d.target}.${d.field}: ${d.before} → ${d.after}`),
    ],
  });

  let staged = false;
  try {
    await callRestrictedOpenWrt(async (call, batchCall) => {
      await options.stageMutations(call, batchCall);
      staged = true;
      await call({
        object: 'uci',
        method: 'apply',
        args: { rollback: true, timeout: options.timeoutSec },
        timeoutMs: 15_000,
      });
    });
  } catch (error) {
    if (staged) {
      // 尽量清理暂存区，防止残留半成品变更
      await callRestrictedOpenWrt(async (_call, batchCall) => {
        await batchCall(
          options.affectedConfigs.map((cfg) => ({
            object: 'uci',
            method: 'revert',
            args: { config: cfg },
            allowErrorCodes: [4],
          })),
        );
      }).catch(() => {});
    }
    const mapped = mapUbusError(error, '应用 OpenWrt 配置失败');
    await updateNetDashOperation(op.id, {
      status: 'failed',
      completedAt: Date.now(),
      error: mapped.message,
    }).catch(() => {});
    throw mapped;
  }

  const appliedAt = Date.now();
  const tx: GatewayPendingTransaction = {
    txId: `tx-${appliedAt}-${randomUUID().slice(0, 8)}`,
    domain: options.domain,
    summary: options.summary,
    actor: options.actor,
    reason: options.reason,
    appliedAt,
    timeoutSec: options.timeoutSec,
    expiresAt: appliedAt + options.timeoutSec * 1000,
    snapshotId: snapshot.id,
    operationId: op.id,
    highRisk: options.highRisk,
    warnings: options.warnings,
    diff: options.diff,
  };
  await saveStoredPendingTx(tx);
  invalidateNetDashCache(NETDASH_CACHE_KEYS.openwrt, NETDASH_CACHE_KEYS.aggregate);

  return {
    action: options.domain,
    message: `配置已暂态应用，请在 ${options.timeoutSec} 秒内确认保留；若路由器失联或超时未确认将自动回滚。`,
    applied: true,
    requiresConfirm: true,
    transaction: tx,
    snapshot: toSnapshotSummary(snapshot),
    diff: options.diff,
    warnings: options.warnings,
  };
}

// ---- 公开只读接口 ----

export async function getOpenWrtGatewayOverview(preferredWanSection?: string): Promise<GatewayOverviewResponse> {
  await applyAppConfigEnvOverrides();
  const config = await getNetDashConfig();
  const [snapshots, recovery, { active: pendingTransaction }] = await Promise.all([
    readStoredSnapshots(),
    getNetDashRecoveryStatus().catch(() => null),
    reconcilePendingTx(),
  ]);

  const recentOperations = (recovery?.state.actions ?? [])
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 12)
    .map((item) => ({
      id: item.id,
      operation: item.operation,
      actor: item.actor,
      status: item.status,
      createdAt: item.createdAt,
      completedAt: item.completedAt,
      reason: item.reason,
      outcome: item.outcome,
      error: item.error,
    }));

  if (config.routerSource !== 'openwrt') {
    return {
      routerSource: config.routerSource,
      supported: false,
      sampledAt: Date.now(),
      system: null,
      wanInterfaces: [],
      wan: null,
      lan: null,
      dhcp: null,
      leases: [],
      dynamicLeases: [],
      zones: [],
      forwards: [],
      firewallRules: [],
      pendingChanges: { network: 0, dhcp: 0, firewall: 0, hasExternalPending: false },
      pendingTransaction: null,
      snapshots: snapshots.map(toSnapshotSummary),
      recentOperations,
      warnings: ['当前主路由数据源并非 OpenWrt，仅展示本地历史快照与操作日志。'],
    };
  }

  const raw = await fetchRouterSnapshot(preferredWanSection);
  return {
    routerSource: config.routerSource,
    supported: true,
    sampledAt: Date.now(),
    system: raw.system,
    wanInterfaces: raw.wanInterfaces,
    wan: raw.wan,
    lan: raw.lan,
    dhcp: raw.dhcp,
    leases: raw.leases,
    dynamicLeases: raw.dynamicLeases,
    zones: raw.zones,
    forwards: raw.forwards,
    firewallRules: raw.firewallRules,
    pendingChanges: raw.pendingChanges,
    pendingTransaction,
    snapshots: snapshots.map(toSnapshotSummary),
    recentOperations,
    warnings: raw.warnings,
  };
}

export async function listOpenWrtGatewaySnapshots(): Promise<GatewaySnapshotSummary[]> {
  const records = await readStoredSnapshots();
  return records.map(toSnapshotSummary);
}

export async function probeOpenWrtGatewayConnection(): Promise<GatewayProbeResult> {
  await assertOpenWrtSource();
  const checkedAt = Date.now();
  const { active, expiredTx } = await reconcilePendingTx(checkedAt);
  const start = Date.now();
  try {
    await callRestrictedOpenWrt((call) => call({
      object: 'system',
      method: 'info',
      timeoutMs: 3500,
    }));
    const remainingSec = active ? Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000)) : 0;
    return {
      reachable: true,
      checkedAt,
      latencyMs: Date.now() - start,
      error: null,
      pendingTransaction: active,
      remainingSec,
      autoRolledBack: Boolean(expiredTx),
    };
  } catch (error) {
    const remainingSec = active ? Math.max(0, Math.ceil((active.expiresAt - Date.now()) / 1000)) : 0;
    return {
      reachable: false,
      checkedAt,
      latencyMs: null,
      error: error instanceof Error ? error.message : 'OpenWrt 暂时无法访问',
      pendingTransaction: active,
      remainingSec,
      autoRolledBack: false,
    };
  }
}

// ---- 公开写操作接口 ----

export async function applyOpenWrtWanConfig(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  config: GatewayWanUpdateInput;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const parsed = wanUpdateSchema.parse(input.config);
    const raw = await fetchRouterSnapshot(parsed.section);
    const targetSection = parsed.section ?? raw.wan?.section ?? 'wan';
    if (!raw.wanInterfaces.includes(targetSection)) {
      throw new GatewayError(400, `目标 WAN 接口不存在或不在白名单中：${targetSection}`);
    }
    const row = raw.networkSections.find((item) => item.type === 'interface' && item.id === targetSection);
    if (!row || !raw.wan) {
      throw new GatewayError(404, `未找到 WAN 接口配置：${targetSection}`);
    }
    const diff = diffWanConfig(raw.wan, parsed);
    if (diff.length === 0) {
      throw new GatewayError(400, 'WAN 配置未发生变化，无需提交');
    }
    const warnings = assessWanWarnings(raw.wan, parsed);
    const plan = planWanUci(row, parsed);
    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'wan',
      snapshotDomains: ['wan'],
      affectedConfigs: ['network'],
      timeoutSec,
      summary: `更新 WAN (${targetSection}) 配置`,
      highRisk: true,
      warnings,
      diff,
      raw,
      stageMutations: async (_call, batchCall) => {
        await batchCall(buildOptionDiffRequests(plan));
      },
    });
  });
}

export async function applyOpenWrtLanConfig(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  config: GatewayLanUpdateInput;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const parsed = lanUpdateSchema.parse(input.config);
    const raw = await fetchRouterSnapshot();
    const row = raw.networkSections.find((item) => item.type === 'interface' && item.id === 'lan');
    if (!row || !raw.lan) {
      throw new GatewayError(404, '未找到 OpenWrt LAN 接口配置');
    }
    const diff = diffLanConfig(raw.lan, parsed);
    if (diff.length === 0) {
      throw new GatewayError(400, 'LAN 配置未发生变化，无需提交');
    }
    const warnings = assessLanWarnings(raw.lan, parsed);
    const plan = planLanUci(row, parsed);
    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'lan',
      snapshotDomains: ['lan'],
      affectedConfigs: ['network'],
      timeoutSec,
      summary: `更新 LAN (${parsed.ipaddr}) 配置`,
      highRisk: true,
      warnings,
      diff,
      raw,
      stageMutations: async (_call, batchCall) => {
        await batchCall(buildOptionDiffRequests(plan));
      },
    });
  });
}

export async function applyOpenWrtDhcpConfig(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  config: GatewayDhcpUpdateInput;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const parsed = dhcpUpdateSchema.parse(input.config);
    const raw = await fetchRouterSnapshot();
    const dhcpRow = raw.dhcpSections.find((item) => item.type === 'dhcp' && (item.id === 'lan' || asString(item.raw.interface) === 'lan'));
    if (!dhcpRow || !raw.dhcp || !raw.lan) {
      throw new GatewayError(404, '未找到 OpenWrt LAN DHCP 配置');
    }
    if (!parsed.ignore) {
      const pool = computeDhcpPoolRange(raw.lan.ipaddr, raw.lan.netmask, parsed.start, parsed.limit);
      if (!pool) {
        throw new GatewayError(400, `DHCP 地址池范围（起始偏移 ${parsed.start}，数量 ${parsed.limit}）超出 LAN 子网 ${raw.lan.ipaddr}/${raw.lan.netmask} 可用主机范围`);
      }
    }
    const diff = diffDhcpConfig(raw.dhcp, parsed);
    if (diff.length === 0) {
      throw new GatewayError(400, 'DHCP 配置未发生变化，无需提交');
    }
    const dnsmasqRow = raw.dhcpSections.find((item) => item.type === 'dnsmasq');
    const plans = planDhcpUci(dhcpRow, dnsmasqRow, parsed);
    const warnings = parsed.ignore ? ['关闭 LAN DHCP 服务后，新接入设备将无法自动获取 IPv4 地址'] : [];
    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'dhcp',
      snapshotDomains: ['dhcp'],
      affectedConfigs: ['dhcp'],
      timeoutSec,
      summary: '更新 LAN DHCP 配置',
      highRisk: parsed.ignore,
      warnings,
      diff,
      raw,
      stageMutations: async (_call, batchCall) => {
        await batchCall(plans.flatMap(buildOptionDiffRequests));
      },
    });
  });
}

export async function upsertOpenWrtStaticLease(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  lease: GatewayStaticLeaseInput;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const parsed = staticLeaseInputSchema.parse(input.lease);
    const raw = await fetchRouterSnapshot();
    if (raw.lan) {
      if (parsed.ip === raw.lan.ipaddr) {
        throw new GatewayError(400, `静态租约 IP 不能与路由器 LAN 网关地址 (${raw.lan.ipaddr}) 冲突`);
      }
      if (!isHostInSubnet(parsed.ip, raw.lan.ipaddr, raw.lan.netmask)) {
        throw new GatewayError(400, `静态租约 IP (${parsed.ip}) 不在当前 LAN 网段 (${raw.lan.ipaddr}/${raw.lan.netmask}) 内`);
      }
    }

    const existing = parsed.id ? raw.leases.find((item) => item.id === parsed.id) ?? null : null;
    if (parsed.id && !existing) {
      throw new GatewayError(404, `未找到要编辑的静态租约：${parsed.id}`);
    }
    for (const item of raw.leases) {
      if (existing && item.id === existing.id) continue;
      if (item.ip === parsed.ip) {
        throw new GatewayError(400, `固定 IP ${parsed.ip} 已被静态租约「${item.name || item.id}」占用`);
      }
      if (item.macs.includes(parsed.mac)) {
        throw new GatewayError(400, `MAC 地址 ${parsed.mac} 已被静态租约「${item.name || item.id}」绑定`);
      }
    }

    const diff = diffLeaseItem(existing, parsed);
    if (diff.length === 0) throw new GatewayError(400, '静态租约未发生变化，无需提交');
    const { setValues, deleteOptions } = leaseToUciValues(parsed);

    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'leases',
      snapshotDomains: ['leases'],
      affectedConfigs: ['dhcp'],
      timeoutSec,
      summary: existing ? `更新静态租约 ${parsed.name}` : `新增静态租约 ${parsed.name}`,
      highRisk: false,
      warnings: [],
      diff,
      raw,
      stageMutations: async (call, batchCall) => {
        if (existing) {
          await batchCall(buildOptionDiffRequests({
            config: 'dhcp',
            section: existing.id,
            setValues,
            deleteOptions,
          }));
        } else {
          await call({
            object: 'uci',
            method: 'add',
            args: { config: 'dhcp', type: 'host', values: setValues },
          });
        }
      },
    });
  });
}

export async function deleteOpenWrtStaticLease(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  id: string;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    if (!isValidUciIdentifier(input.id)) throw new GatewayError(400, '静态租约 ID 无效');
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const raw = await fetchRouterSnapshot();
    const existing = raw.leases.find((item) => item.id === input.id);
    if (!existing) throw new GatewayError(404, `未找到静态租约：${input.id}`);
    const diff = diffLeaseItem(existing, null);
    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'leases',
      snapshotDomains: ['leases'],
      affectedConfigs: ['dhcp'],
      timeoutSec,
      summary: `删除静态租约 ${existing.name || existing.ip}`,
      highRisk: false,
      warnings: [],
      diff,
      raw,
      stageMutations: async (call) => {
        await call({ object: 'uci', method: 'delete', args: { config: 'dhcp', section: existing.id } });
      },
    });
  });
}

export async function upsertOpenWrtPortForward(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  rule: GatewayPortForwardInput;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const parsed = portForwardInputSchema.parse(input.rule);
    const raw = await fetchRouterSnapshot();
    const validZones = new Set(raw.zones.map((zone) => zone.name));
    if (!validateZoneName(parsed.src, validZones, false)) {
      throw new GatewayError(400, `源安全域不存在：${parsed.src}`);
    }
    if (!validateZoneName(parsed.dest, validZones, false)) {
      throw new GatewayError(400, `目标安全域不存在：${parsed.dest}`);
    }
    const existing = parsed.id ? raw.forwards.find((item) => item.id === parsed.id) ?? null : null;
    if (parsed.id && !existing) {
      throw new GatewayError(404, `未找到要编辑的端口转发规则：${parsed.id}`);
    }
    const diff = diffPortForwardItem(existing, parsed);
    if (diff.length === 0) throw new GatewayError(400, '端口转发规则未发生变化，无需提交');
    const { setValues, deleteOptions } = portForwardToUciValues(parsed);
    const warnings = parsed.enabled && parsed.src.toLowerCase() === 'wan'
      ? [`启用后将把外网端口 ${parsed.srcDport} (${parsed.proto}) 映射到内网 ${parsed.destIp}:${parsed.destPort || parsed.srcDport}`]
      : [];

    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'forwards',
      snapshotDomains: ['forwards'],
      affectedConfigs: ['firewall'],
      timeoutSec,
      summary: existing ? `更新端口转发 ${parsed.name}` : `新增端口转发 ${parsed.name}`,
      highRisk: parsed.enabled && parsed.src.toLowerCase() === 'wan',
      warnings,
      diff,
      raw,
      stageMutations: async (call, batchCall) => {
        if (existing) {
          await batchCall(buildOptionDiffRequests({
            config: 'firewall',
            section: existing.id,
            setValues,
            deleteOptions,
          }));
        } else {
          await call({
            object: 'uci',
            method: 'add',
            args: { config: 'firewall', type: 'redirect', values: setValues },
          });
        }
      },
    });
  });
}

export async function deleteOpenWrtPortForward(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  id: string;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    if (!isValidUciIdentifier(input.id)) throw new GatewayError(400, '端口转发 ID 无效');
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const raw = await fetchRouterSnapshot();
    const existing = raw.forwards.find((item) => item.id === input.id);
    if (!existing) throw new GatewayError(404, `未找到端口转发规则：${input.id}`);
    const diff = diffPortForwardItem(existing, null);
    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'forwards',
      snapshotDomains: ['forwards'],
      affectedConfigs: ['firewall'],
      timeoutSec,
      summary: `删除端口转发 ${existing.name}`,
      highRisk: false,
      warnings: [],
      diff,
      raw,
      stageMutations: async (call) => {
        await call({ object: 'uci', method: 'delete', args: { config: 'firewall', section: existing.id } });
      },
    });
  });
}

export async function upsertOpenWrtFirewallRule(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  rule: GatewayFirewallRuleInput;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const parsed = firewallRuleInputSchema.parse(input.rule);
    const raw = await fetchRouterSnapshot();
    const validZones = new Set(raw.zones.map((zone) => zone.name));
    if (!validateZoneName(parsed.src, validZones, true)) {
      throw new GatewayError(400, `源安全域不存在：${parsed.src}`);
    }
    if (!validateZoneName(parsed.dest, validZones, true)) {
      throw new GatewayError(400, `目标安全域不存在：${parsed.dest}`);
    }
    const existing = parsed.id ? raw.firewallRules.find((item) => item.id === parsed.id) ?? null : null;
    if (parsed.id && !existing) {
      throw new GatewayError(404, `未找到要编辑的防火墙规则：${parsed.id}`);
    }
    const diff = diffFirewallRuleItem(existing, parsed);
    if (diff.length === 0) throw new GatewayError(400, '防火墙规则未发生变化，无需提交');
    const warnings = assessFirewallRuleWarnings(parsed);
    const { setValues, deleteOptions } = firewallRuleToUciValues(parsed);

    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'firewall',
      snapshotDomains: ['firewall'],
      affectedConfigs: ['firewall'],
      timeoutSec,
      summary: existing ? `更新防火墙规则 ${parsed.name}` : `新增防火墙规则 ${parsed.name}`,
      highRisk: warnings.length > 0 || parsed.target !== 'ACCEPT',
      warnings,
      diff,
      raw,
      stageMutations: async (call, batchCall) => {
        if (existing) {
          await batchCall(buildOptionDiffRequests({
            config: 'firewall',
            section: existing.id,
            setValues,
            deleteOptions,
          }));
        } else {
          await call({
            object: 'uci',
            method: 'add',
            args: { config: 'firewall', type: 'rule', values: setValues },
          });
        }
      },
    });
  });
}

export async function deleteOpenWrtFirewallRule(input: {
  actor: string;
  reason: string;
  timeoutSec?: number;
  id: string;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    if (!isValidUciIdentifier(input.id)) throw new GatewayError(400, '防火墙规则 ID 无效');
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const raw = await fetchRouterSnapshot();
    const existing = raw.firewallRules.find((item) => item.id === input.id);
    if (!existing) throw new GatewayError(404, `未找到防火墙规则：${input.id}`);
    const diff = diffFirewallRuleItem(existing, null);
    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'firewall',
      snapshotDomains: ['firewall'],
      affectedConfigs: ['firewall'],
      timeoutSec,
      summary: `删除防火墙规则 ${existing.name}`,
      highRisk: true,
      warnings: existing.hasAdvancedFields ? ['该规则包含扩展属性，删除后无法仅通过基础字段重建，但已自动生成变更前快照'] : [],
      diff,
      raw,
      stageMutations: async (call) => {
        await call({ object: 'uci', method: 'delete', args: { config: 'firewall', section: existing.id } });
      },
    });
  });
}

// ---- 事务确认、回滚与快照操作 ----

export async function confirmOpenWrtGatewayTransaction(actor: string): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const { active, expiredTx } = await reconcilePendingTx();
    if (!active) {
      throw new GatewayError(
        409,
        expiredTx
          ? `事务「${expiredTx.summary}」已超过确认窗口，OpenWrt 已自动回滚配置，请刷新核对当前状态`
          : '当前没有待确认的配置变更',
        'NO_PENDING_TRANSACTION',
      );
    }
    try {
      await callRestrictedOpenWrt((call) => call({ object: 'uci', method: 'confirm', timeoutMs: 10_000 }));
    } catch (error) {
      const mapped = mapUbusError(error, '确认配置提交失败');
      if (mapped.code === 'UBUS_NOT_FOUND') {
        await saveStoredPendingTx(null);
        if (active.operationId) {
          await updateNetDashOperation(active.operationId, {
            status: 'failed',
            completedAt: Date.now(),
            error: 'OpenWrt 确认窗口已过期并自动回滚',
          }).catch(() => {});
        }
        throw new GatewayError(409, '确认窗口已过期，OpenWrt 已自动回滚配置，请刷新核对当前状态', 'ALREADY_ROLLED_BACK');
      }
      throw mapped;
    }

    await saveStoredPendingTx(null);
    if (active.operationId) {
      await updateNetDashOperation(active.operationId, {
        status: 'succeeded',
        completedAt: Date.now(),
        outcome: `已由 ${actor} 确认提交，配置已正式生效`,
      }).catch(() => {});
    }
    invalidateNetDashCache(NETDASH_CACHE_KEYS.openwrt, NETDASH_CACHE_KEYS.aggregate);
    const overview = await getOpenWrtGatewayOverview();
    return {
      action: 'confirm',
      message: `已确认提交「${active.summary}」，回滚保护定时器已关闭。`,
      applied: true,
      requiresConfirm: false,
      transaction: null,
      snapshot: null,
      diff: active.diff,
      warnings: [],
      overview,
    };
  });
}

export async function rollbackOpenWrtGatewayTransaction(actor: string): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const { active } = await reconcilePendingTx();
    try {
      await callRestrictedOpenWrt((call) => call({
        object: 'uci',
        method: 'rollback',
        allowErrorCodes: [4],
        timeoutMs: 15_000,
      }));
    } catch (error) {
      throw mapUbusError(error, '执行配置回滚失败');
    }

    await saveStoredPendingTx(null);
    if (active?.operationId) {
      await updateNetDashOperation(active.operationId, {
        status: 'cancelled',
        completedAt: Date.now(),
        outcome: `已由 ${actor} 主动触发回滚，恢复至变更前配置`,
      }).catch(() => {});
    }
    invalidateNetDashCache(NETDASH_CACHE_KEYS.openwrt, NETDASH_CACHE_KEYS.aggregate);
    const overview = await getOpenWrtGatewayOverview();
    return {
      action: 'rollback',
      message: active ? `已立即回滚「${active.summary}」并恢复原配置。` : '已向路由器发送回滚指令。',
      applied: false,
      requiresConfirm: false,
      transaction: null,
      snapshot: null,
      diff: [],
      warnings: [],
      overview,
    };
  });
}

export async function createManualOpenWrtSnapshot(input: {
  actor: string;
  label: string;
  reason?: string;
}): Promise<GatewaySnapshotSummary> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const label = input.label.trim().slice(0, 80) || '手动配置快照';
    const reason = (input.reason?.trim() || '管理员手动创建备份快照').slice(0, 300);
    const raw = await fetchRouterSnapshot();
    const record = await createSnapshotRecord(raw, {
      kind: 'manual',
      actor: input.actor,
      label,
      reason,
      domains: ['wan', 'lan', 'dhcp', 'leases', 'forwards', 'firewall'],
    });
    return toSnapshotSummary(record);
  });
}

export async function deleteOpenWrtSnapshot(snapshotId: string): Promise<void> {
  return withWriteLock(async () => {
    const snapshots = await readStoredSnapshots();
    const next = snapshots.filter((item) => item.id !== snapshotId);
    if (next.length === snapshots.length) {
      throw new GatewayError(404, `未找到快照：${snapshotId}`);
    }
    await saveStoredSnapshots(next);
  });
}

export async function restoreOpenWrtSnapshot(input: {
  actor: string;
  snapshotId: string;
  domains?: SnapshotDomain[];
  reason: string;
  timeoutSec?: number;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const timeoutSec = rollbackTimeoutSchema.parse(input.timeoutSec ?? DEFAULT_ROLLBACK_TIMEOUT_SEC);
    const snapshots = await readStoredSnapshots();
    const target = snapshots.find((item) => item.id === input.snapshotId);
    if (!target) throw new GatewayError(404, `未找到指定快照：${input.snapshotId}`);

    const domains = snapshotDomainsSchema.parse(
      input.domains && input.domains.length > 0 ? input.domains : target.domains,
    );
    const raw = await fetchRouterSnapshot(target.data.wan.section);
    const affectedConfigs = new Set<'network' | 'dhcp' | 'firewall'>();
    const diff: GatewayDiffEntry[] = [];
    const warnings: string[] = ['快照恢复同样启用超时自动回滚保护；PPPoE 密码不会从快照覆盖。'];

    const validatedWan = domains.includes('wan')
      ? wanUpdateSchema.parse({
        section: target.data.wan.section,
        proto: target.data.wan.proto,
        device: target.data.wan.device,
        peerdns: target.data.wan.peerdns,
        dns: target.data.wan.dns,
        mtu: target.data.wan.mtu,
        metric: target.data.wan.metric,
        ipv6: target.data.wan.ipv6,
        disabled: target.data.wan.disabled,
        ipaddr: target.data.wan.ipaddr,
        netmask: target.data.wan.netmask,
        gateway: target.data.wan.gateway,
        username: target.data.wan.username,
        keepalive: target.data.wan.keepalive,
        hostname: target.data.wan.hostname,
      })
      : null;

    const validatedLan = domains.includes('lan')
      ? lanUpdateSchema.parse({
        ipaddr: target.data.lan.ipaddr,
        netmask: target.data.lan.netmask,
        gateway: target.data.lan.gateway,
        dns: target.data.lan.dns,
        mtu: target.data.lan.mtu,
        ip6assign: target.data.lan.ip6assign,
        delegate: target.data.lan.delegate,
      })
      : null;

    const validatedDhcp = domains.includes('dhcp')
      ? dhcpUpdateSchema.parse({
        ignore: target.data.dhcp.ignore,
        start: target.data.dhcp.start,
        limit: target.data.dhcp.limit,
        leasetime: target.data.dhcp.leasetime,
        force: target.data.dhcp.force,
        dynamicdhcp: target.data.dhcp.dynamicdhcp,
        dhcpv6: target.data.dhcp.dhcpv6,
        ra: target.data.dhcp.ra,
        raSlaac: target.data.dhcp.raSlaac,
        dhcpOptions: target.data.dhcp.dhcpOptions,
        localDomain: target.data.dhcp.localDomain,
      })
      : null;

    const validatedLeases = domains.includes('leases')
      ? target.data.leases.map((item) => staticLeaseInputSchema.parse({
        id: item.id,
        name: item.name,
        mac: item.mac,
        ip: item.ip,
        leasetime: item.leasetime,
        dns: item.dns,
      }))
      : null;

    const validatedForwards = domains.includes('forwards')
      ? target.data.forwards.map((item) => portForwardInputSchema.parse({
        id: item.id,
        name: item.name,
        enabled: item.enabled,
        src: item.src,
        dest: item.dest,
        proto: item.proto,
        srcDport: item.srcDport,
        destIp: item.destIp,
        destPort: item.destPort,
        reflection: item.reflection,
        family: item.family,
      }))
      : null;

    const validatedFirewall = domains.includes('firewall')
      ? target.data.firewall.map((item) => firewallRuleInputSchema.parse({
        id: item.id,
        name: item.name,
        enabled: item.enabled,
        src: item.src,
        dest: item.dest,
        proto: item.proto,
        family: item.family,
        srcIp: item.srcIp,
        srcPort: item.srcPort,
        destIp: item.destIp,
        destPort: item.destPort,
        target: item.target,
      }))
      : null;

    if (validatedWan && raw.wan) {
      affectedConfigs.add('network');
      diff.push(...diffWanConfig(raw.wan, validatedWan));
    }
    if (validatedLan && raw.lan) {
      affectedConfigs.add('network');
      diff.push(...diffLanConfig(raw.lan, validatedLan));
    }
    if (validatedDhcp && raw.dhcp) {
      affectedConfigs.add('dhcp');
      diff.push(...diffDhcpConfig(raw.dhcp, validatedDhcp));
    }
    if (validatedLeases) {
      affectedConfigs.add('dhcp');
      diff.push({ domain: 'leases', target: '静态租约集合', field: '条目数', before: String(raw.leases.length), after: String(validatedLeases.length) });
    }
    if (validatedForwards) {
      affectedConfigs.add('firewall');
      diff.push({ domain: 'forwards', target: '端口转发集合', field: '条目数', before: String(raw.forwards.length), after: String(validatedForwards.length) });
    }
    if (validatedFirewall) {
      affectedConfigs.add('firewall');
      diff.push({ domain: 'firewall', target: '防火墙规则集合', field: '条目数', before: String(raw.firewallRules.length), after: String(validatedFirewall.length) });
    }

    if (affectedConfigs.size === 0) {
      throw new GatewayError(400, '没有可恢复的配置域');
    }

    return runProtectedUciTransaction({
      actor: input.actor,
      reason,
      domain: 'restore',
      snapshotDomains: domains,
      affectedConfigs: [...affectedConfigs],
      timeoutSec,
      summary: `恢复快照「${target.label}」(${domains.join(', ')})`,
      highRisk: true,
      warnings,
      diff,
      raw,
      stageMutations: async (call, batchCall) => {
        const requests: OpenWrtUbusRequest[] = [];
        if (validatedWan) {
          const wanRow = raw.networkSections.find((item) => item.type === 'interface' && item.id === target.data.wan.section);
          if (wanRow) requests.push(...buildOptionDiffRequests(planWanUci(wanRow, validatedWan)));
        }
        if (validatedLan) {
          const lanRow = raw.networkSections.find((item) => item.type === 'interface' && item.id === 'lan');
          if (lanRow) requests.push(...buildOptionDiffRequests(planLanUci(lanRow, validatedLan)));
        }
        if (validatedDhcp) {
          const dhcpRow = raw.dhcpSections.find((item) => item.type === 'dhcp' && (item.id === 'lan' || asString(item.raw.interface) === 'lan'));
          const dnsmasqRow = raw.dhcpSections.find((item) => item.type === 'dnsmasq');
          if (dhcpRow) requests.push(...planDhcpUci(dhcpRow, dnsmasqRow, validatedDhcp).flatMap(buildOptionDiffRequests));
        }

        if (requests.length > 0) await batchCall(requests);

        // 同步集合型 UCI 节：仅操作同 .type 节，绝不触碰 zone/forwarding/defaults 等其他节
        if (validatedLeases) {
          const existingById = new Map(raw.leases.map((item) => [item.id, item]));
          const desiredIds = new Set(validatedLeases.map((item) => item.id).filter(Boolean));
          for (const item of raw.leases) {
            if (!desiredIds.has(item.id)) {
              await call({ object: 'uci', method: 'delete', args: { config: 'dhcp', section: item.id } });
            }
          }
          for (const item of validatedLeases) {
            const { setValues, deleteOptions } = leaseToUciValues(item);
            if (item.id && existingById.has(item.id)) {
              await batchCall(buildOptionDiffRequests({ config: 'dhcp', section: item.id, setValues, deleteOptions }));
            } else {
              await call({ object: 'uci', method: 'add', args: { config: 'dhcp', type: 'host', values: setValues } });
            }
          }
        }

        if (validatedForwards) {
          const existingById = new Map(raw.forwards.map((item) => [item.id, item]));
          const desiredIds = new Set(validatedForwards.map((item) => item.id).filter(Boolean));
          for (const item of raw.forwards) {
            if (!desiredIds.has(item.id)) {
              await call({ object: 'uci', method: 'delete', args: { config: 'firewall', section: item.id } });
            }
          }
          for (const item of validatedForwards) {
            const { setValues, deleteOptions } = portForwardToUciValues(item);
            if (item.id && existingById.has(item.id)) {
              await batchCall(buildOptionDiffRequests({ config: 'firewall', section: item.id, setValues, deleteOptions }));
            } else {
              await call({ object: 'uci', method: 'add', args: { config: 'firewall', type: 'redirect', values: setValues } });
            }
          }
        }

        if (validatedFirewall) {
          const existingById = new Map(raw.firewallRules.map((item) => [item.id, item]));
          const desiredIds = new Set(validatedFirewall.map((item) => item.id).filter(Boolean));
          for (const item of raw.firewallRules) {
            if (!desiredIds.has(item.id)) {
              await call({ object: 'uci', method: 'delete', args: { config: 'firewall', section: item.id } });
            }
          }
          for (const item of validatedFirewall) {
            const { setValues, deleteOptions } = firewallRuleToUciValues(item);
            if (item.id && existingById.has(item.id)) {
              await batchCall(buildOptionDiffRequests({ config: 'firewall', section: item.id, setValues, deleteOptions }));
            } else {
              await call({ object: 'uci', method: 'add', args: { config: 'firewall', type: 'rule', values: setValues } });
            }
          }
        }
      },
    });
  });
}

// ---- WAN 重拨与路由器重启 ----

export async function reconnectOpenWrtWan(input: {
  actor: string;
  interfaceName?: string;
  mode?: 'reconnect' | 'renew';
  reason: string;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const mode = input.mode === 'renew' ? 'renew' : 'reconnect';
    const raw = await fetchRouterSnapshot(input.interfaceName);
    const target = input.interfaceName?.trim() || raw.wan?.section || 'wan';
    if (!raw.wanInterfaces.includes(target)) {
      throw new GatewayError(400, `目标 WAN 接口无效或不在白名单中：${target}`);
    }
    const wanBefore = raw.runtimeMap.get(target)?.ipv4Addresses[0]?.address ?? '';
    const op = await recordNetDashOperation({
      type: 'router-wan-redial',
      operation: 'router-wan-redial',
      source: 'manual',
      actor: input.actor,
      status: 'pending',
      reason: `[网关设置] ${target} ${mode === 'renew' ? 'DHCP 续约' : 'WAN 重拨'}：${reason}`,
      wanIpBefore: wanBefore,
    });

    try {
      await callRestrictedOpenWrt((call) => call({
        object: `network.interface.${target}`,
        method: mode === 'renew' ? 'renew' : 'up',
        timeoutMs: 12_000,
      }));
      await updateNetDashOperation(op.id, {
        status: 'succeeded',
        completedAt: Date.now(),
        outcome: `已向 OpenWrt 下发 ${target} ${mode === 'renew' ? 'DHCP 续约' : '重拨'} 指令`,
      });
    } catch (error) {
      const mapped = mapUbusError(error, 'WAN 重拨失败');
      await updateNetDashOperation(op.id, {
        status: 'failed',
        completedAt: Date.now(),
        error: mapped.message,
      }).catch(() => {});
      throw mapped;
    }

    invalidateNetDashCache(NETDASH_CACHE_KEYS.openwrt, NETDASH_CACHE_KEYS.aggregate);
    return {
      action: 'wan-reconnect',
      message: `已向 OpenWrt 接口 ${target} 下发${mode === 'renew' ? ' DHCP 续约' : '重拨'}指令，外网可能会短暂中断数秒。`,
      applied: true,
      requiresConfirm: false,
      transaction: null,
      snapshot: null,
      diff: [],
      warnings: [],
    };
  });
}

export async function rebootOpenWrtRouter(input: {
  actor: string;
  reason: string;
}): Promise<GatewayMutationResult> {
  return withWriteLock(async () => {
    await assertOpenWrtSource();
    const reason = reasonSchema.parse(input.reason);
    const { active } = await reconcilePendingTx();
    if (active) {
      throw new GatewayError(
        409,
        `当前存在未确认的配置变更（${active.summary}），禁止在待确认窗口内重启路由器，请先确认或回滚`,
        'PENDING_TRANSACTION_EXISTS',
      );
    }

    const op = await recordNetDashOperation({
      type: 'router-reboot',
      operation: 'router-reboot',
      source: 'manual',
      actor: input.actor,
      status: 'pending',
      reason: `[网关设置] 重启 OpenWrt 路由器：${reason}`,
    });

    try {
      await callRestrictedOpenWrt((call) => call({
        object: 'system',
        method: 'reboot',
        timeoutMs: 8_000,
      }));
      await updateNetDashOperation(op.id, {
        status: 'succeeded',
        completedAt: Date.now(),
        outcome: '已向 OpenWrt 下发重启指令，预计 30–90 秒后恢复上线',
      });
    } catch (error) {
      const mapped = mapUbusError(error, '触发 OpenWrt 重启失败');
      await updateNetDashOperation(op.id, {
        status: 'failed',
        completedAt: Date.now(),
        error: mapped.message,
      }).catch(() => {});
      throw mapped;
    }

    invalidateNetDashCache(NETDASH_CACHE_KEYS.openwrt, NETDASH_CACHE_KEYS.aggregate);
    return {
      action: 'reboot',
      message: '已向 OpenWrt 下发重启指令。全网与管理接口将中断约 30–90 秒，请稍后刷新核对上线状态。',
      applied: true,
      requiresConfirm: false,
      transaction: null,
      snapshot: null,
      diff: [],
      warnings: ['路由器正在重启，全部局域网与外网连接将短暂中断'],
    };
  });
}

export { MIN_ROLLBACK_TIMEOUT_SEC, MAX_ROLLBACK_TIMEOUT_SEC, DEFAULT_ROLLBACK_TIMEOUT_SEC };
