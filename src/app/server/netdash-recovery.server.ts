import { randomUUID } from 'node:crypto';
import { resolve4 } from 'node:dns/promises';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { sendNetDashNotification } from '@/app/server/netdash-notification.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { UptimeRobotClient } from '@/app/server/netdash-uptimerobot.server';
import { getRepositories } from '@/app/server/repositories';
import type { JsonValue } from '@/app/server/repositories/types';
import type { UptimeRobotMonitor, UptimeRobotSnapshot } from '@/app/server/netdash-uptimerobot.server';

const RECOVERY_STATE_KEY = 'recovery-state';
const RECOVERY_INTERVAL_MS = 60_000;
const RECOVERY_TIMEZONE = 'Asia/Shanghai';
const MAX_ACTION_HISTORY = 50;

export type NetDashRecoveryClassification =
  | 'healthy'
  | 'monitor-partial-failure'
  | 'monitor-source-unavailable'
  | 'local-service-failure'
  | 'router-unreachable'
  | 'wan-outage'
  | 'wan-address-unavailable'
  | 'dns-mismatch'
  | 'router-path-failure';

export interface NetDashRecoveryConfig {
  enabled: boolean;
  dryRun: boolean;
  apiKey: string;
  statusPageUrl: string;
  monitorIds: number[];
  localHealthUrls: string[];
  publicHosts: string[];
  minimumDownMonitors: number;
  confirmations: number;
  rebootStartHour: number;
  rebootEndHour: number;
  rebootCooldownMs: number;
  maximumReboots24h: number;
}

export interface NetDashRecoveryHealthCheck {
  target: string;
  ok: boolean;
  status: number | null;
  error: string | null;
}

export interface NetDashRecoveryDnsCheck {
  host: string;
  addresses: string[];
  matchesWan: boolean;
  error: string | null;
}

export interface NetDashRecoveryEvidence {
  uptimeSource: UptimeRobotSnapshot['source'] | 'unavailable';
  monitors: UptimeRobotMonitor[];
  localHealth: NetDashRecoveryHealthCheck[];
  routerReachable: boolean;
  wanHealthy: boolean;
  wanIp: string;
  dns: NetDashRecoveryDnsCheck[];
  classification: NetDashRecoveryClassification;
  collectedAt: number;
}

export type NetDashOperationType =
  | 'router-wan-redial'
  | 'router-reboot'
  | 'service-restart'
  | 'configuration-change'
  | 'diagnostic';

export type NetDashOperationStatus = 'pending' | 'scheduled' | 'succeeded' | 'failed' | 'cancelled';

export interface NetDashRecoveryAction {
  id: string;
  type: 'router-wan-redial' | 'router-reboot' | 'manual-operation';
  operation: NetDashOperationType;
  source: 'automatic' | 'manual';
  actor: string;
  status: NetDashOperationStatus;
  createdAt: number;
  completedAt: number | null;
  scheduledFor: number | null;
  scheduleId: number | null;
  reason: string;
  evidence: string[];
  wanIpBefore: string;
  wanIpAfter: string | null;
  outcome: string | null;
  error: string | null;
}

export interface NetDashOperationInput {
  id?: string;
  type?: NetDashRecoveryAction['type'];
  operation: NetDashOperationType;
  source?: NetDashRecoveryAction['source'];
  actor: string;
  status?: NetDashOperationStatus;
  createdAt?: number;
  completedAt?: number | null;
  scheduledFor?: number | null;
  scheduleId?: number | null;
  reason: string;
  evidence?: string[];
  wanIpBefore?: string;
  wanIpAfter?: string | null;
  outcome?: string | null;
  error?: string | null;
}

export interface NetDashOperationUpdate {
  status?: NetDashOperationStatus;
  completedAt?: number | null;
  scheduledFor?: number | null;
  scheduleId?: number | null;
  evidence?: string[];
  wanIpAfter?: string | null;
  outcome?: string | null;
  error?: string | null;
}

export interface NetDashRecoveryIncident {
  fingerprint: string;
  firstSeenAt: number;
  lastSeenAt: number;
  consecutiveFailures: number;
  confirmedAt: number | null;
  classification: NetDashRecoveryClassification;
  notificationKind: 'outside-window' | 'blocked' | 'dry-run' | 'action' | null;
  notifiedAt: number | null;
}

export interface NetDashRecoveryState {
  version: 1;
  updatedAt: number;
  lastEvaluationAt: number | null;
  lastError: string | null;
  lastEvidence: NetDashRecoveryEvidence | null;
  incident: NetDashRecoveryIncident | null;
  actions: NetDashRecoveryAction[];
}

export interface NetDashRecoveryResult {
  config: Omit<NetDashRecoveryConfig, 'apiKey'> & { hasApiKey: boolean };
  state: NetDashRecoveryState;
}

interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

interface RecoveryRuntimeState {
  timer: ReturnType<typeof setInterval> | null;
  inFlight: Promise<NetDashRecoveryResult> | null;
  stateLock: Promise<void>;
}

const globalForRecovery = globalThis as typeof globalThis & {
  netDashRecoveryRuntime?: RecoveryRuntimeState;
};

function getRuntimeState(): RecoveryRuntimeState {
  globalForRecovery.netDashRecoveryRuntime ??= {
    timer: null,
    inFlight: null,
    stateLock: Promise.resolve(),
  };
  return globalForRecovery.netDashRecoveryRuntime;
}

/** 串行化状态修改，避免长时间探测覆盖并发写入的操作日志（消除 Lost Update）。 */
async function mutateState<T>(
  mutator: (state: NetDashRecoveryState) => Promise<T> | T,
): Promise<{ state: NetDashRecoveryState; result: T }> {
  const runtime = getRuntimeState();
  let release!: () => void;
  const previous = runtime.stateLock;
  runtime.stateLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    const state = await readState();
    const result = await mutator(state);
    await saveState(state);
    return { state, result };
  } finally {
    release();
  }
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function parseInteger(value: string | undefined, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(parsed)));
}

function parseList(value: string | undefined): string[] {
  return [...new Set(String(value ?? '')
    .split(/[\s,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean))];
}

function parseMonitorIds(value: string | undefined): number[] {
  return parseList(value)
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

export function getNetDashRecoveryConfig(): NetDashRecoveryConfig {
  return {
    enabled: parseBoolean(process.env.NETDASH_RECOVERY_ENABLED, false),
    dryRun: parseBoolean(process.env.NETDASH_RECOVERY_DRY_RUN, true),
    apiKey: process.env.UPTIMEROBOT_API_KEY?.trim() ?? '',
    statusPageUrl: process.env.UPTIMEROBOT_STATUS_PAGE_URL?.trim() ?? '',
    monitorIds: parseMonitorIds(process.env.NETDASH_RECOVERY_MONITOR_IDS),
    localHealthUrls: parseList(process.env.NETDASH_RECOVERY_LOCAL_HEALTH_URLS),
    publicHosts: parseList(process.env.NETDASH_RECOVERY_PUBLIC_HOSTS),
    minimumDownMonitors: parseInteger(process.env.NETDASH_RECOVERY_MIN_DOWN_MONITORS, 2, 1, 20),
    confirmations: parseInteger(process.env.NETDASH_RECOVERY_CONFIRMATIONS, 3, 2, 10),
    rebootStartHour: parseInteger(process.env.NETDASH_RECOVERY_REBOOT_START_HOUR, 0, 0, 23),
    rebootEndHour: parseInteger(process.env.NETDASH_RECOVERY_REBOOT_END_HOUR, 7, 1, 24),
    rebootCooldownMs: parseInteger(process.env.NETDASH_RECOVERY_REBOOT_COOLDOWN_MINUTES, 360, 60, 1440) * 60_000,
    maximumReboots24h: parseInteger(process.env.NETDASH_RECOVERY_MAX_REBOOTS_24H, 2, 1, 5),
  };
}

function publicConfig(config: NetDashRecoveryConfig): NetDashRecoveryResult['config'] {
  const { apiKey, ...safe } = config;
  return { ...safe, hasApiKey: Boolean(apiKey) };
}

function emptyState(): NetDashRecoveryState {
  return {
    version: 1,
    updatedAt: Date.now(),
    lastEvaluationAt: null,
    lastError: null,
    lastEvidence: null,
    incident: null,
    actions: [],
  };
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function normalizeText(value: unknown, fallback = '', maximum = 2000): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maximum);
}

function normalizeEvidence(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, 1000))
    .filter(Boolean)
    .slice(0, 20);
}

function mapLegacyOperation(raw: unknown, type?: unknown): NetDashOperationType {
  if (raw === 'router-wan-redial' || raw === 'ikuai-wan-redial') return 'router-wan-redial';
  if (raw === 'router-reboot' || raw === 'ikuai-reboot') return 'router-reboot';
  if (raw === 'service-restart' || raw === 'configuration-change' || raw === 'diagnostic') return raw;
  if (type === 'ikuai-reboot-schedule' || type === 'router-reboot') return 'router-reboot';
  if (type === 'router-wan-redial') return 'router-wan-redial';
  return 'diagnostic';
}

function normalizeAction(value: unknown): NetDashRecoveryAction | null {
  const row = toRecord(value);
  const id = normalizeText(row.id, '', 120);
  const createdAt = Number(row.createdAt);
  if (!id || !Number.isFinite(createdAt) || createdAt <= 0) return null;

  const allowedStatuses = new Set<NetDashOperationStatus>([
    'pending',
    'scheduled',
    'succeeded',
    'failed',
    'cancelled',
  ]);
  const operation = mapLegacyOperation(row.operation, row.type);
  const status = allowedStatuses.has(row.status as NetDashOperationStatus)
    ? row.status as NetDashOperationStatus
    : row.error
      ? 'failed'
      : row.scheduleId != null
        ? 'scheduled'
        : 'pending';
  const completedAt = row.completedAt == null ? null : Number(row.completedAt);
  const scheduledFor = row.scheduledFor == null ? null : Number(row.scheduledFor);
  const scheduleId = row.scheduleId == null ? null : Number(row.scheduleId);
  const type: NetDashRecoveryAction['type'] = row.type === 'router-wan-redial'
    ? 'router-wan-redial'
    : row.type === 'router-reboot' || row.type === 'ikuai-reboot-schedule'
      ? 'router-reboot'
      : 'manual-operation';

  return {
    id,
    type,
    operation,
    source: row.source === 'manual' ? 'manual' : 'automatic',
    actor: normalizeText(row.actor, row.source === 'manual' ? 'manual' : 'netdash-recovery', 120),
    status,
    createdAt,
    completedAt: completedAt != null && Number.isFinite(completedAt) ? completedAt : null,
    scheduledFor: scheduledFor != null && Number.isFinite(scheduledFor) ? scheduledFor : null,
    scheduleId: scheduleId != null && Number.isFinite(scheduleId) ? scheduleId : null,
    reason: normalizeText(row.reason, '未记录原因'),
    evidence: normalizeEvidence(row.evidence),
    wanIpBefore: normalizeText(row.wanIpBefore, '', 64),
    wanIpAfter: row.wanIpAfter == null ? null : normalizeText(row.wanIpAfter, '', 64) || null,
    outcome: row.outcome == null ? null : normalizeText(row.outcome, '', 2000) || null,
    error: row.error == null ? null : normalizeText(row.error, '', 2000) || null,
  };
}

export function normalizeNetDashRecoveryState(value: unknown): NetDashRecoveryState {
  const root = toRecord(value);
  if (root.version !== 1) return emptyState();
  return {
    version: 1,
    updatedAt: Number(root.updatedAt) || Date.now(),
    lastEvaluationAt: root.lastEvaluationAt == null ? null : Number(root.lastEvaluationAt) || null,
    lastError: typeof root.lastError === 'string' ? root.lastError : null,
    lastEvidence: root.lastEvidence && typeof root.lastEvidence === 'object'
      ? root.lastEvidence as unknown as NetDashRecoveryEvidence
      : null,
    incident: root.incident && typeof root.incident === 'object'
      ? root.incident as unknown as NetDashRecoveryIncident
      : null,
    actions: Array.isArray(root.actions)
      ? root.actions.map(normalizeAction).filter((action): action is NetDashRecoveryAction => action !== null).slice(-MAX_ACTION_HISTORY)
      : [],
  };
}

async function readState(): Promise<NetDashRecoveryState> {
  return normalizeNetDashRecoveryState(await getRepositories().netdash.getConfigJson(RECOVERY_STATE_KEY));
}

async function saveState(state: NetDashRecoveryState): Promise<void> {
  state.updatedAt = Date.now();
  state.actions = state.actions.slice(-MAX_ACTION_HISTORY);
  await getRepositories().netdash.upsertConfigJson(RECOVERY_STATE_KEY, state as unknown as JsonValue);
}

function getZonedParts(timestamp: number, timezone = RECOVERY_TIMEZONE): ZonedDateParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(timestamp));
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
  };
}

export function isWithinNetDashRebootWindow(
  timestamp: number,
  startHour: number,
  endHour: number,
  timezone = RECOVERY_TIMEZONE,
): boolean {
  const { hour } = getZonedParts(timestamp, timezone);
  if (startHour === endHour) return false;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

function isPublicIpv4(ip: string): boolean {
  const parts = ip.trim().split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  return a < 224;
}

async function checkLocalHealth(target: string): Promise<NetDashRecoveryHealthCheck> {
  try {
    const response = await fetch(target, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return {
      target,
      ok: response.ok,
      status: response.status,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      target,
      ok: false,
      status: null,
      error: error instanceof Error ? error.message : '内网健康检查失败',
    };
  }
}

async function checkDns(host: string, wanIp: string): Promise<NetDashRecoveryDnsCheck> {
  try {
    const addresses = await resolve4(host);
    return {
      host,
      addresses,
      matchesWan: Boolean(wanIp) && addresses.includes(wanIp),
      error: null,
    };
  } catch (error) {
    return {
      host,
      addresses: [],
      matchesWan: false,
      error: error instanceof Error ? error.message : 'DNS 查询失败',
    };
  }
}

function selectMonitors(snapshot: UptimeRobotSnapshot, config: NetDashRecoveryConfig): UptimeRobotMonitor[] {
  if (config.monitorIds.length === 0) return snapshot.monitors;
  const byId = new Map(snapshot.monitors.map((monitor) => [monitor.id, monitor]));
  return config.monitorIds.map((id) => byId.get(id) ?? {
    id,
    name: `monitor-${id}`,
    url: null,
    status: 'unknown' as const,
    uptimeRatio: null,
  });
}

export function classifyNetDashRecoveryEvidence(input: {
  monitors: UptimeRobotMonitor[];
  minimumDownMonitors: number;
  localHealth: NetDashRecoveryHealthCheck[];
  routerReachable: boolean;
  wanIp: string;
  dns: NetDashRecoveryDnsCheck[];
}): NetDashRecoveryClassification {
  const downCount = input.monitors.filter((monitor) => monitor.status === 'down').length;
  if (downCount === 0) {
    return input.monitors.length > 0 && input.monitors.every((monitor) => monitor.status === 'up')
      ? 'healthy'
      : 'monitor-source-unavailable';
  }
  if (input.monitors.length < input.minimumDownMonitors || downCount !== input.monitors.length) {
    return 'monitor-partial-failure';
  }
  if (input.localHealth.length > 0 && input.localHealth.some((check) => !check.ok)) {
    return 'local-service-failure';
  }
  if (!input.routerReachable) return 'router-unreachable';
  // 支持 CDN / Tunnel / FRP 场景：只要配置了公网域名，则要求 DNS 至少可解析出 A 记录；
  // 若家宽直连拥有公网 IP 且 DNS 全不匹配且无任何解析结果，才归为 dns-mismatch。
  if (input.dns.length > 0 && input.dns.some((check) => check.addresses.length === 0)) {
    return 'dns-mismatch';
  }
  if (input.wanIp && !isPublicIpv4(input.wanIp) && input.dns.every((check) => !check.matchesWan) && input.dns.length === 0) {
    return 'wan-address-unavailable';
  }
  return 'router-path-failure';
}

async function readOpenWrtWanStatus(): Promise<{ reachable: boolean; healthy: boolean; ip: string }> {
  try {
    const res = await executeOpenWrtUbus((call) => call({
      object: 'network.interface.wan',
      method: 'status',
      allowErrorCodes: [4],
    }));
    const up = res.up === true;
    const ipv4 = Array.isArray(res['ipv4-address']) ? res['ipv4-address'] : [];
    const first = ipv4[0] && typeof ipv4[0] === 'object' ? ipv4[0] as Record<string, unknown> : null;
    const ip = typeof first?.address === 'string' ? first.address.trim() : '';
    return { reachable: true, healthy: up, ip };
  } catch {
    return { reachable: false, healthy: false, ip: '' };
  }
}

async function collectEvidence(
  config: NetDashRecoveryConfig,
  snapshot: UptimeRobotSnapshot,
  now: number,
): Promise<NetDashRecoveryEvidence> {
  const monitors = selectMonitors(snapshot, config);
  const [localHealth, wan] = await Promise.all([
    Promise.all(config.localHealthUrls.map(checkLocalHealth)),
    readOpenWrtWanStatus(),
  ]);
  const hostsFromMonitors = monitors.flatMap((monitor) => {
    if (!monitor.url) return [];
    try {
      return [new URL(monitor.url).hostname];
    } catch {
      return [];
    }
  });
  const hosts = [...new Set([...config.publicHosts, ...hostsFromMonitors])];
  const dns = await Promise.all(hosts.map((host) => checkDns(host, wan.ip)));
  const classification = classifyNetDashRecoveryEvidence({
    monitors,
    minimumDownMonitors: config.minimumDownMonitors,
    localHealth,
    routerReachable: wan.reachable,
    wanIp: wan.ip,
    dns,
  });
  return {
    uptimeSource: snapshot.source,
    monitors,
    localHealth,
    routerReachable: wan.reachable,
    wanHealthy: wan.healthy,
    wanIp: wan.ip,
    dns,
    classification,
    collectedAt: now,
  };
}

async function collectWanFallbackEvidence(
  config: NetDashRecoveryConfig,
  now: number,
): Promise<NetDashRecoveryEvidence> {
  const [localHealth, wan] = await Promise.all([
    Promise.all(config.localHealthUrls.map(checkLocalHealth)),
    readOpenWrtWanStatus(),
  ]);
  const monitors = config.monitorIds.map((id) => ({
    id,
    name: `monitor-${id}`,
    url: null,
    status: 'unknown' as const,
    uptimeRatio: null,
  }));
  const classification: NetDashRecoveryClassification = localHealth.length > 0 && localHealth.some((check) => !check.ok)
    ? 'local-service-failure'
    : !wan.reachable
      ? 'router-unreachable'
      : wan.healthy
        ? 'monitor-source-unavailable'
        : 'wan-outage';
  return {
    uptimeSource: 'unavailable',
    monitors,
    localHealth,
    routerReachable: wan.reachable,
    wanHealthy: wan.healthy,
    wanIp: wan.ip,
    dns: [],
    classification,
    collectedAt: now,
  };
}

function incidentFingerprint(monitors: UptimeRobotMonitor[]): string {
  return monitors.filter((monitor) => monitor.status === 'down').map((monitor) => monitor.id).sort().join(',');
}

function updateIncident(
  current: NetDashRecoveryIncident | null,
  evidence: NetDashRecoveryEvidence,
  confirmations: number,
  now: number,
): NetDashRecoveryIncident {
  const fingerprint = incidentFingerprint(evidence.monitors) || evidence.classification;
  const sameIncident = current?.fingerprint === fingerprint;
  const consecutiveFailures = sameIncident ? current.consecutiveFailures + 1 : 1;
  return {
    fingerprint,
    firstSeenAt: sameIncident ? current.firstSeenAt : now,
    lastSeenAt: now,
    consecutiveFailures,
    confirmedAt: sameIncident
      ? current.confirmedAt ?? (consecutiveFailures >= confirmations ? now : null)
      : consecutiveFailures >= confirmations ? now : null,
    classification: evidence.classification,
    notificationKind: sameIncident ? current.notificationKind : null,
    notifiedAt: sameIncident ? current.notifiedAt : null,
  };
}

function actionLimitReason(state: NetDashRecoveryState, config: NetDashRecoveryConfig, now: number): string | null {
  const counted = state.actions.filter((action) => (
    (action.type === 'router-wan-redial' || action.type === 'router-reboot')
    && (action.status === 'pending' || action.status === 'scheduled' || action.status === 'succeeded')
    && action.source === 'automatic'
  ));
  const latest = counted.at(-1);
  if (latest && now - latest.createdAt < config.rebootCooldownMs) {
    return `仍在 ${Math.ceil((config.rebootCooldownMs - (now - latest.createdAt)) / 60_000)} 分钟冷却期内`;
  }
  const recent = counted.filter((action) => action.createdAt >= now - 24 * 60 * 60_000);
  if (recent.length >= config.maximumReboots24h) return `已达到 24 小时 ${config.maximumReboots24h} 次自愈上限`;
  return null;
}

function evidenceSummary(evidence: NetDashRecoveryEvidence): string {
  const monitors = evidence.monitors.map((monitor) => `${monitor.name}:${monitor.status}`).join('、');
  const local = evidence.localHealth.map((check) => `${check.target}:${check.ok ? '正常' : check.error ?? '失败'}`).join('\n');
  const dns = evidence.dns.map((check) => `${check.host} → ${check.addresses.join('/') || '无结果'}${check.matchesWan ? '（直连匹配）' : ''}`).join('\n');
  return [
    `UptimeRobot：${monitors || '无'}`,
    `内网健康检查：\n${local || '未配置'}`,
    `OpenWrt 主路由：${evidence.routerReachable ? '可达' : '不可达'}，WAN ${evidence.wanHealthy ? '在线' : '断线'}，IP ${evidence.wanIp || '无'}`,
    `DNS：\n${dns || '未配置'}`,
  ].join('\n\n');
}

async function notifyIncident(
  state: NetDashRecoveryState,
  kind: NetDashRecoveryIncident['notificationKind'],
  title: string,
  content: string,
  now: number,
): Promise<void> {
  if (!state.incident || state.incident.notificationKind === kind) return;
  if (await sendNetDashNotification(title, content)) {
    state.incident.notificationKind = kind;
    state.incident.notifiedAt = now;
  }
}

async function handleConfirmedIncident(
  state: NetDashRecoveryState,
  evidence: NetDashRecoveryEvidence,
  config: NetDashRecoveryConfig,
  now: number,
): Promise<void> {
  const summary = evidenceSummary(evidence);
  if (!['router-path-failure', 'wan-outage'].includes(evidence.classification)) {
    await notifyIncident(
      state,
      'blocked',
      '⚠️ [NetDash] 公网故障需人工处理',
      `自动修复条件不完整：${evidence.classification}\n\n${summary}`,
      now,
    );
    return;
  }

  const withinWindow = isWithinNetDashRebootWindow(now, config.rebootStartHour, config.rebootEndHour);
  if (!withinWindow) {
    await notifyIncident(
      state,
      'outside-window',
      '🚨 [NetDash] 公网入口故障（未自动修复）',
      `已确认路由公网入口异常，但当前不在自动修复时间窗口。\n\n${summary}`,
      now,
    );
    return;
  }

  const limitReason = actionLimitReason(state, config, now);
  if (limitReason) {
    await notifyIncident(
      state,
      'blocked',
      '🚨 [NetDash] 自愈熔断',
      `${limitReason}，本轮只通知。\n\n${summary}`,
      now,
    );
    return;
  }

  if (config.dryRun) {
    await notifyIncident(
      state,
      'dry-run',
      '🧪 [NetDash] 自愈观察模式命中',
      `全部自愈条件已满足；观察模式未向 OpenWrt 下发 WAN 重拨。\n\n${summary}`,
      now,
    );
    return;
  }

  const action: NetDashRecoveryAction = {
    id: `wan-redial-${now}`,
    type: 'router-wan-redial',
    operation: 'router-wan-redial',
    source: 'automatic',
    actor: 'netdash-recovery',
    status: 'pending',
    createdAt: now,
    completedAt: null,
    scheduledFor: null,
    scheduleId: null,
    reason: evidence.classification === 'wan-outage'
      ? 'UptimeRobot 不可达且 OpenWrt 报告 WAN 断线，执行阶梯自愈（WAN 重拨）'
      : 'UptimeRobot 全部目标故障且内网服务正常，执行阶梯自愈（WAN 重拨）',
    evidence: [summary],
    wanIpBefore: evidence.wanIp,
    wanIpAfter: null,
    outcome: null,
    error: null,
  };
  state.actions.push(action);

  try {
    await executeOpenWrtUbus((call) => call({ object: 'network.interface.wan', method: 'up' }));
    action.status = 'succeeded';
    action.completedAt = Date.now();
    action.outcome = '已触发 OpenWrt WAN 接口重拨，等待下一轮巡检核验恢复状态';
    await notifyIncident(
      state,
      'action',
      '🔧 [NetDash] 已触发 OpenWrt WAN 自动重拨',
      `${action.outcome}\n\n${summary}`,
      now,
    );
  } catch (error) {
    action.status = 'failed';
    action.completedAt = Date.now();
    action.error = error instanceof Error ? error.message : 'OpenWrt WAN 重拨失败';
    await notifyIncident(
      state,
      'blocked',
      '❌ [NetDash] OpenWrt 自动重拨失败',
      `${action.error}\n\n${summary}`,
      now,
    );
  }
}

async function evaluate(now: number): Promise<NetDashRecoveryResult> {
  await applyAppConfigEnvOverrides();
  const config = getNetDashRecoveryConfig();
  const netdashConfig = await getNetDashConfig();
  if (!config.enabled || netdashConfig.routerSource !== 'openwrt') {
    config.enabled = false;
    return { config: publicConfig(config), state: await readState() };
  }

  let evidence: NetDashRecoveryEvidence;
  let lastError: string | null = null;
  try {
    const snapshot = await new UptimeRobotClient({
      apiKey: config.apiKey,
      statusPageUrl: config.statusPageUrl,
    }).getSnapshot(now);
    evidence = await collectEvidence(config, snapshot, now);
    lastError = snapshot.warning;
  } catch (error) {
    lastError = error instanceof Error ? error.message : '网络自愈检测失败';
    evidence = await collectWanFallbackEvidence(config, now);
  }

  const { state } = await mutateState(async (draft) => {
    draft.lastEvaluationAt = now;
    draft.lastEvidence = evidence;
    draft.lastError = lastError;

    if (evidence.classification === 'healthy' || evidence.classification === 'monitor-partial-failure') {
      if (draft.incident?.confirmedAt && evidence.classification === 'healthy') {
        // 回填最近一次自动重拨动作的恢复后 WAN IP
        const latestAction = [...draft.actions].reverse().find(
          (item) => item.source === 'automatic' && item.wanIpAfter === null && item.createdAt >= draft.incident!.firstSeenAt,
        );
        if (latestAction && evidence.wanIp) {
          latestAction.wanIpAfter = evidence.wanIp;
          latestAction.outcome = `已验证公网恢复，当前 WAN IP：${evidence.wanIp}`;
        }
        await sendNetDashNotification(
          '✅ [NetDash] 公网监控已恢复',
          `故障持续约 ${Math.max(1, Math.round((now - draft.incident.firstSeenAt) / 60_000))} 分钟。\n\n${evidenceSummary(evidence)}`,
        );
      }
      draft.incident = null;
      return;
    }

    draft.incident = updateIncident(draft.incident, evidence, config.confirmations, now);
    if (draft.incident.confirmedAt) {
      await handleConfirmedIncident(draft, evidence, config, now);
    }
  });

  return { config: publicConfig(config), state };
}

export async function evaluateNetDashRecovery(now = Date.now()): Promise<NetDashRecoveryResult> {
  const runtime = getRuntimeState();
  if (runtime.inFlight) return runtime.inFlight;
  runtime.inFlight = evaluate(now).finally(() => {
    runtime.inFlight = null;
  });
  return runtime.inFlight;
}

export async function getNetDashRecoveryStatus(): Promise<NetDashRecoveryResult> {
  await applyAppConfigEnvOverrides();
  const config = getNetDashRecoveryConfig();
  if ((await getNetDashConfig()).routerSource !== 'openwrt') config.enabled = false;
  return { config: publicConfig(config), state: await readState() };
}

/** 写入一条持久化网络操作日志（带内存串行锁避免并发覆盖）。 */
export async function recordNetDashOperation(input: NetDashOperationInput): Promise<NetDashRecoveryAction> {
  await applyAppConfigEnvOverrides();
  const createdAt = input.createdAt ?? Date.now();
  const action = normalizeAction({
    id: input.id ?? `operation-${createdAt}-${randomUUID().slice(0, 8)}`,
    type: input.type ?? 'manual-operation',
    operation: input.operation,
    source: input.source ?? 'manual',
    actor: input.actor,
    status: input.status ?? 'pending',
    createdAt,
    completedAt: input.completedAt ?? null,
    scheduledFor: input.scheduledFor ?? null,
    scheduleId: input.scheduleId ?? null,
    reason: input.reason,
    evidence: input.evidence ?? [],
    wanIpBefore: input.wanIpBefore ?? '',
    wanIpAfter: input.wanIpAfter ?? null,
    outcome: input.outcome ?? null,
    error: input.error ?? null,
  });
  if (!action || !action.actor || !action.reason) {
    throw new Error('网络操作日志缺少操作人或原因');
  }

  await mutateState((state) => {
    state.actions.push(action);
  });
  return action;
}

/** 更新既有网络操作日志；证据采用追加去重，保留操作前后完整链路。 */
export async function updateNetDashOperation(
  id: string,
  patch: NetDashOperationUpdate,
): Promise<NetDashRecoveryAction> {
  await applyAppConfigEnvOverrides();
  const { result } = await mutateState((state) => {
    const index = state.actions.findIndex((action) => action.id === id);
    if (index < 0) throw new Error(`未找到网络操作日志：${id}`);
    const current = state.actions[index];
    const definedPatch = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as NetDashOperationUpdate;
    const evidence = definedPatch.evidence
      ? [...new Set([...current.evidence, ...normalizeEvidence(definedPatch.evidence)])]
      : current.evidence;
    const updated = normalizeAction({
      ...current,
      ...definedPatch,
      evidence,
    });
    if (!updated) throw new Error(`网络操作日志更新无效：${id}`);
    state.actions[index] = updated;
    return updated;
  });
  return result;
}

/** 手动触发 OpenWrt WAN 接口重拨（先落库审计日志再下发 ubus）。 */
export async function triggerManualOpenWrtWanRedial(input: {
  actor: string;
  reason: string;
  evidence?: string[];
}): Promise<NetDashRecoveryAction> {
  await applyAppConfigEnvOverrides();
  const now = Date.now();
  if ((await getNetDashConfig()).routerSource !== 'openwrt') {
    throw new Error('当前主路由未切换为 OpenWrt，无法执行 WAN 重拨');
  }
  const before = await readOpenWrtWanStatus();
  const action = await recordNetDashOperation({
    type: 'router-wan-redial',
    operation: 'router-wan-redial',
    source: 'manual',
    actor: input.actor,
    status: 'pending',
    createdAt: now,
    reason: input.reason,
    evidence: input.evidence,
    wanIpBefore: before.ip,
  });

  try {
    await executeOpenWrtUbus((call) => call({ object: 'network.interface.wan', method: 'up' }));
    return updateNetDashOperation(action.id, {
      status: 'succeeded',
      completedAt: Date.now(),
      outcome: '已触发 OpenWrt WAN 接口重拨',
    });
  } catch (error) {
    return updateNetDashOperation(action.id, {
      status: 'failed',
      completedAt: Date.now(),
      error: error instanceof Error ? error.message : 'OpenWrt WAN 重拨失败',
    });
  }
}

export function ensureNetDashRecoveryScheduler(): void {
  const runtime = getRuntimeState();
  if (runtime.timer) return;
  runtime.timer = setInterval(() => {
    void evaluateNetDashRecovery().catch((error) => {
      console.error('NetDash 网络自愈检测失败:', error);
    });
  }, RECOVERY_INTERVAL_MS);
  runtime.timer.unref();
  const initialTimer = setTimeout(() => {
    void evaluateNetDashRecovery().catch((error) => {
      console.error('NetDash 网络自愈初始化失败:', error);
    });
  }, 10_000);
  initialTimer.unref();
}
