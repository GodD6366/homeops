import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants as fsConstants } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';

import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getSystemBarkKey, sendMessageByBark } from '@/app/server/bark.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { getRepositories } from '@/app/server/repositories';
import type { JsonValue } from '@/app/server/repositories/types';
import type {
  SpeedSample,
  SpeedtestActiveRun,
  SpeedtestConfig,
  SpeedtestDashboardResponse,
  SpeedtestHelperStatus,
  SpeedtestMode,
  SpeedtestProxyContext,
  SpeedtestProxyNodeOption,
  SpeedtestProxySource,
  SpeedtestRecord,
  SpeedtestRuntimeState,
  SpeedtestStreamEvent,
  SpeedtestThresholdBreach,
  SpeedtestThresholdEvaluation,
  SpeedtestTrigger,
} from '@/app/types/netdash-speedtest.type';

const CONFIG_KEY = 'speedtest-config';
const HISTORY_KEY = 'speedtest-history';
const RUNTIME_KEY = 'speedtest-runtime';

export const SPEEDTEST_UPSTREAM_REVISION = 'imetn/homelab-os@3677d934c55d20f2004f4b60a2ed0b8cf5340f35';
export const CURRENT_PROXY_TARGET = '__current__';

const SCHEDULER_TICK_MS = 60_000;
const WAN_TIMEOUT_MS = 68_000;
const PROXY_TIMEOUT_MS = 40_000;
const MAX_STORED_SAMPLES = 120;
const MAX_LAN_CONCURRENCY = 4;

export const DEFAULT_SPEEDTEST_CONFIG: SpeedtestConfig = {
  scheduleEnabled: false,
  scheduleIntervalMinutes: 360,
  preferredServerId: '',
  preferredRegions: [],
  minDownloadMbps: null,
  minUploadMbps: null,
  maxLatencyMs: null,
  alertEnabled: false,
  alertCooldownMinutes: 120,
  alertOnManual: false,
  historyLimit: 200,
  proxyGroup: '',
  proxySource: 'cloudflare',
  proxyStreams: 6,
};

interface PersistedRuntime {
  lastScheduledRunAt: number | null;
  lastScheduledStatus: 'ok' | 'error' | null;
  lastScheduledError: string | null;
  lastAlertAt: number | null;
  lastAlertSummary: string | null;
}

const DEFAULT_PERSISTED_RUNTIME: PersistedRuntime = {
  lastScheduledRunAt: null,
  lastScheduledStatus: null,
  lastScheduledError: null,
  lastAlertAt: null,
  lastAlertSummary: null,
};

interface SpeedtestGlobalState {
  activeRun: SpeedtestActiveRun | null;
  lanActiveCount: number;
  historyQueue: Promise<unknown>;
  schedulerTimer: ReturnType<typeof setInterval> | null;
  schedulerTickInFlight: boolean;
  missingHelperWarned: boolean;
}

const GLOBAL_STATE_KEY = '__netdashSpeedtestState';

function getState(): SpeedtestGlobalState {
  const host = globalThis as typeof globalThis & { [GLOBAL_STATE_KEY]?: SpeedtestGlobalState };
  host[GLOBAL_STATE_KEY] ??= {
    activeRun: null,
    lanActiveCount: 0,
    historyQueue: Promise.resolve(),
    schedulerTimer: null,
    schedulerTickInFlight: false,
    missingHelperWarned: false,
  };
  return host[GLOBAL_STATE_KEY];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 与首页 MySpeed Widget 保持一致：>= 100 Mbps 按整数比较，避免 124.9 显示 125 却触发告警。 */
export function roundedSpeedMbps(value: number): number {
  return value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
}

function optionalPositiveNumber(value: unknown, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.min(max, round1(parsed));
}

function clampInt(value: unknown, minVal: number, maxVal: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maxVal, Math.max(minVal, Math.round(parsed)));
}

function normalizeProxySource(value: unknown): SpeedtestProxySource {
  if (value === 'vultr' || value === 'cachefly' || value === 'cloudflare') return value;
  return DEFAULT_SPEEDTEST_CONFIG.proxySource;
}

export function normalizeSpeedtestConfig(value: unknown): SpeedtestConfig {
  const raw = isRecord(value) ? value : {};
  const rawServerId = typeof raw.preferredServerId === 'string' ? raw.preferredServerId.trim() : '';
  const preferredServerId = /^\d{1,12}$/.test(rawServerId) ? rawServerId : '';

  const rawRegions = Array.isArray(raw.preferredRegions)
    ? raw.preferredRegions
    : typeof raw.preferredRegions === 'string'
      ? raw.preferredRegions.split(/[,，\n]/)
      : [];
  const preferredRegions = [...new Set(
    rawRegions
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim().slice(0, 40))
      .filter(Boolean),
  )].slice(0, 16);

  const proxyGroup = typeof raw.proxyGroup === 'string'
    ? raw.proxyGroup.trim().slice(0, 128)
    : DEFAULT_SPEEDTEST_CONFIG.proxyGroup;

  return {
    scheduleEnabled: typeof raw.scheduleEnabled === 'boolean'
      ? raw.scheduleEnabled
      : DEFAULT_SPEEDTEST_CONFIG.scheduleEnabled,
    scheduleIntervalMinutes: clampInt(
      raw.scheduleIntervalMinutes,
      30,
      10_080,
      DEFAULT_SPEEDTEST_CONFIG.scheduleIntervalMinutes,
    ),
    preferredServerId,
    preferredRegions,
    minDownloadMbps: optionalPositiveNumber(raw.minDownloadMbps, 100_000),
    minUploadMbps: optionalPositiveNumber(raw.minUploadMbps, 100_000),
    maxLatencyMs: optionalPositiveNumber(raw.maxLatencyMs, 10_000),
    alertEnabled: typeof raw.alertEnabled === 'boolean'
      ? raw.alertEnabled
      : DEFAULT_SPEEDTEST_CONFIG.alertEnabled,
    alertCooldownMinutes: clampInt(
      raw.alertCooldownMinutes,
      5,
      10_080,
      DEFAULT_SPEEDTEST_CONFIG.alertCooldownMinutes,
    ),
    alertOnManual: typeof raw.alertOnManual === 'boolean'
      ? raw.alertOnManual
      : DEFAULT_SPEEDTEST_CONFIG.alertOnManual,
    historyLimit: clampInt(raw.historyLimit, 20, 500, DEFAULT_SPEEDTEST_CONFIG.historyLimit),
    proxyGroup,
    proxySource: normalizeProxySource(raw.proxySource),
    proxyStreams: clampInt(raw.proxyStreams, 1, 8, DEFAULT_SPEEDTEST_CONFIG.proxyStreams),
  };
}

function normalizePersistedRuntime(value: unknown): PersistedRuntime {
  const raw = isRecord(value) ? value : {};
  const lastScheduledRunAt = typeof raw.lastScheduledRunAt === 'number' && Number.isFinite(raw.lastScheduledRunAt)
    ? raw.lastScheduledRunAt
    : null;
  const lastScheduledStatus = raw.lastScheduledStatus === 'ok' || raw.lastScheduledStatus === 'error'
    ? raw.lastScheduledStatus
    : null;
  const lastScheduledError = typeof raw.lastScheduledError === 'string' && raw.lastScheduledError.trim()
    ? raw.lastScheduledError.trim().slice(0, 400)
    : null;
  const lastAlertAt = typeof raw.lastAlertAt === 'number' && Number.isFinite(raw.lastAlertAt)
    ? raw.lastAlertAt
    : null;
  const lastAlertSummary = typeof raw.lastAlertSummary === 'string' && raw.lastAlertSummary.trim()
    ? raw.lastAlertSummary.trim().slice(0, 400)
    : null;
  return {
    lastScheduledRunAt,
    lastScheduledStatus,
    lastScheduledError,
    lastAlertAt,
    lastAlertSummary,
  };
}

function compactSamples(samples: readonly SpeedSample[] | undefined): SpeedSample[] | undefined {
  if (!Array.isArray(samples) || samples.length === 0) return undefined;
  const cleaned: SpeedSample[] = [];
  let prevMs = -1;
  for (const item of samples) {
    if (!item || !Number.isFinite(item.ms) || !Number.isFinite(item.mbps)) continue;
    const ms = Math.max(0, Math.round(item.ms));
    const mbps = Math.max(0, Math.min(100_000, round1(item.mbps)));
    if (ms <= prevMs) continue;
    cleaned.push({ ms, mbps });
    prevMs = ms;
  }
  if (cleaned.length <= MAX_STORED_SAMPLES) return cleaned.length > 0 ? cleaned : undefined;
  const step = (cleaned.length - 1) / (MAX_STORED_SAMPLES - 1);
  const reduced: SpeedSample[] = [];
  for (let i = 0; i < MAX_STORED_SAMPLES; i += 1) {
    reduced.push(cleaned[Math.round(i * step)]);
  }
  return reduced;
}

function normalizeRecord(value: unknown): SpeedtestRecord | null {
  if (!isRecord(value)) return null;
  const id = typeof value.id === 'string' && value.id.trim() ? value.id.trim() : '';
  const mode = value.mode === 'wan' || value.mode === 'lan' || value.mode === 'proxy' ? value.mode : null;
  const trigger = value.trigger === 'manual' || value.trigger === 'scheduled' || value.trigger === 'capability'
    ? value.trigger
    : 'manual';
  const createdAt = typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
    ? value.createdAt
    : null;
  if (!id || !mode || createdAt === null) return null;

  const numOrNull = (raw: unknown): number | null => {
    if (raw === null || raw === undefined) return null;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? round1(parsed) : null;
  };
  const bytesOrUndef = (raw: unknown): number | undefined => {
    if (raw === null || raw === undefined) return undefined;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
  };
  const parseSamples = (raw: unknown): SpeedSample[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    return compactSamples(
      raw.flatMap((entry) => (
        isRecord(entry) && typeof entry.ms === 'number' && typeof entry.mbps === 'number'
          ? [{ ms: entry.ms, mbps: entry.mbps }]
          : []
      )),
    );
  };

  return {
    id,
    mode,
    trigger,
    ok: value.ok !== false,
    downMbps: numOrNull(value.downMbps),
    upMbps: numOrNull(value.upMbps),
    latencyMs: numOrNull(value.latencyMs),
    jitterMs: numOrNull(value.jitterMs),
    downBytes: bytesOrUndef(value.downBytes),
    upBytes: bytesOrUndef(value.upBytes),
    server: typeof value.server === 'string' ? value.server.slice(0, 160) : '',
    isp: typeof value.isp === 'string' && value.isp.trim() ? value.isp.trim().slice(0, 120) : undefined,
    target: typeof value.target === 'string' && value.target.trim() ? value.target.trim().slice(0, 160) : undefined,
    source: typeof value.source === 'string' && value.source.trim() ? value.source.trim().slice(0, 80) : 'builtin',
    exitIp: typeof value.exitIp === 'string' && value.exitIp.trim() ? value.exitIp.trim().slice(0, 80) : undefined,
    exitColo: typeof value.exitColo === 'string' && value.exitColo.trim() ? value.exitColo.trim().slice(0, 32) : undefined,
    exitOrg: typeof value.exitOrg === 'string' && value.exitOrg.trim() ? value.exitOrg.trim().slice(0, 120) : undefined,
    downSamples: parseSamples(value.downSamples),
    upSamples: parseSamples(value.upSamples),
    error: typeof value.error === 'string' && value.error.trim() ? value.error.trim().slice(0, 400) : null,
    thresholdPassed: typeof value.thresholdPassed === 'boolean' ? value.thresholdPassed : undefined,
    thresholdBreaches: Array.isArray(value.thresholdBreaches)
      ? value.thresholdBreaches.filter((item): item is string => typeof item === 'string').slice(0, 8)
      : undefined,
    createdAt,
  };
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 解析随应用构建的内置 Go 测速辅助二进制路径。 */
export function resolveSpeedtestHelper(): SpeedtestHelperStatus {
  const candidates = [
    process.env.SPEEDTEST_HELPER_BIN?.trim(),
    join(process.cwd(), 'build', 'homeops-speedtest'),
    join(process.cwd(), 'bin', 'homeops-speedtest'),
  ].filter((item): item is string => Boolean(item));

  for (const candidate of candidates) {
    if (isExecutable(candidate)) {
      return {
        available: true,
        path: candidate,
        upstream: SPEEDTEST_UPSTREAM_REVISION,
      };
    }
  }
  return {
    available: false,
    path: candidates[0] ?? join(process.cwd(), 'build', 'homeops-speedtest'),
    upstream: SPEEDTEST_UPSTREAM_REVISION,
  };
}

export async function getSpeedtestConfig(): Promise<SpeedtestConfig> {
  try {
    const raw = await getRepositories().netdash.getConfigJson(CONFIG_KEY);
    return normalizeSpeedtestConfig(raw);
  } catch (error) {
    console.error('读取测速配置失败，回退默认配置:', error);
    return { ...DEFAULT_SPEEDTEST_CONFIG };
  }
}

export async function saveSpeedtestConfig(patch: unknown): Promise<SpeedtestConfig> {
  const current = await getSpeedtestConfig();
  const merged = isRecord(patch) ? { ...current, ...patch } : patch;
  const normalized = normalizeSpeedtestConfig(merged);
  await getRepositories().netdash.upsertConfigJson(CONFIG_KEY, normalized as unknown as JsonValue);
  return normalized;
}

async function readPersistedRuntime(): Promise<PersistedRuntime> {
  try {
    const raw = await getRepositories().netdash.getConfigJson(RUNTIME_KEY);
    return normalizePersistedRuntime(raw);
  } catch (error) {
    console.error('读取测速运行态失败:', error);
    return { ...DEFAULT_PERSISTED_RUNTIME };
  }
}

async function writePersistedRuntime(patch: Partial<PersistedRuntime>): Promise<PersistedRuntime> {
  const current = await readPersistedRuntime();
  const next: PersistedRuntime = { ...current, ...patch };
  await getRepositories().netdash.upsertConfigJson(RUNTIME_KEY, next as unknown as JsonValue);
  return next;
}

export async function getSpeedtestRuntimeState(config?: SpeedtestConfig): Promise<SpeedtestRuntimeState> {
  const [resolvedConfig, persisted] = await Promise.all([
    config ? Promise.resolve(config) : getSpeedtestConfig(),
    readPersistedRuntime(),
  ]);
  const state = getState();
  const schedulerActive = Boolean(state.schedulerTimer);
  const nextScheduledRunAt = resolvedConfig.scheduleEnabled
    ? (persisted.lastScheduledRunAt ?? Date.now()) + resolvedConfig.scheduleIntervalMinutes * 60_000
    : null;
  return {
    ...persisted,
    schedulerActive,
    nextScheduledRunAt,
  };
}

async function readHistoryRecords(): Promise<SpeedtestRecord[]> {
  try {
    const raw = await getRepositories().netdash.getConfigJson(HISTORY_KEY);
    if (!Array.isArray(raw)) return [];
    const records: SpeedtestRecord[] = [];
    for (const item of raw) {
      const normalized = normalizeRecord(item);
      if (normalized) records.push(normalized);
    }
    return records.sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    console.error('读取测速历史失败:', error);
    return [];
  }
}

function enqueueHistoryMutation<T>(task: () => Promise<T>): Promise<T> {
  const state = getState();
  const next = state.historyQueue.then(task, task);
  state.historyQueue = next.then(() => undefined, () => undefined);
  return next;
}

export async function listSpeedtestHistory(options?: {
  mode?: SpeedtestMode | 'all';
  limit?: number;
}): Promise<SpeedtestRecord[]> {
  const records = await readHistoryRecords();
  const mode = options?.mode ?? 'all';
  const filtered = mode === 'all' ? records : records.filter((item) => item.mode === mode);
  const limit = clampInt(options?.limit ?? 100, 1, 500, 100);
  return filtered.slice(0, limit);
}

export async function appendSpeedtestHistory(record: SpeedtestRecord): Promise<SpeedtestRecord> {
  return enqueueHistoryMutation(async () => {
    const [config, existing] = await Promise.all([
      getSpeedtestConfig(),
      readHistoryRecords(),
    ]);
    const sanitized: SpeedtestRecord = {
      ...record,
      downSamples: compactSamples(record.downSamples),
      upSamples: compactSamples(record.upSamples),
    };
    const next = [sanitized, ...existing.filter((item) => item.id !== sanitized.id)]
      .slice(0, config.historyLimit);
    await getRepositories().netdash.upsertConfigJson(HISTORY_KEY, next as unknown as JsonValue);
    return sanitized;
  });
}

export async function deleteSpeedtestHistory(id?: string): Promise<{ deleted: number }> {
  return enqueueHistoryMutation(async () => {
    if (!id) {
      const existing = await readHistoryRecords();
      await getRepositories().netdash.upsertConfigJson(HISTORY_KEY, [] as unknown as JsonValue);
      return { deleted: existing.length };
    }
    const existing = await readHistoryRecords();
    const next = existing.filter((item) => item.id !== id);
    if (next.length !== existing.length) {
      await getRepositories().netdash.upsertConfigJson(HISTORY_KEY, next as unknown as JsonValue);
    }
    return { deleted: existing.length - next.length };
  });
}

/** 评估外网测速结果是否满足达标阈值。 */
export function evaluateSpeedtestThresholds(
  record: Pick<SpeedtestRecord, 'ok' | 'downMbps' | 'upMbps' | 'latencyMs'>,
  config: Pick<SpeedtestConfig, 'minDownloadMbps' | 'minUploadMbps' | 'maxLatencyMs'>,
): SpeedtestThresholdEvaluation {
  const breaches: SpeedtestThresholdBreach[] = [];
  if (!record.ok) {
    return { passed: false, breaches };
  }
  if (
    config.minDownloadMbps !== null
    && record.downMbps !== null
    && roundedSpeedMbps(record.downMbps) < config.minDownloadMbps
  ) {
    breaches.push({
      metric: 'download',
      actual: record.downMbps,
      threshold: config.minDownloadMbps,
      message: `下行 ${record.downMbps.toFixed(1)} Mbps 低于达标线 ${config.minDownloadMbps} Mbps`,
    });
  }
  if (
    config.minUploadMbps !== null
    && record.upMbps !== null
    && roundedSpeedMbps(record.upMbps) < config.minUploadMbps
  ) {
    breaches.push({
      metric: 'upload',
      actual: record.upMbps,
      threshold: config.minUploadMbps,
      message: `上行 ${record.upMbps.toFixed(1)} Mbps 低于达标线 ${config.minUploadMbps} Mbps`,
    });
  }
  if (
    config.maxLatencyMs !== null
    && record.latencyMs !== null
    && record.latencyMs > config.maxLatencyMs
  ) {
    breaches.push({
      metric: 'latency',
      actual: record.latencyMs,
      threshold: config.maxLatencyMs,
      message: `延迟 ${record.latencyMs.toFixed(1)} ms 高于阈值 ${config.maxLatencyMs} ms`,
    });
  }
  return { passed: breaches.length === 0, breaches };
}

async function maybeSendThresholdAlert(
  record: SpeedtestRecord,
  evaluation: SpeedtestThresholdEvaluation,
  config: SpeedtestConfig,
): Promise<void> {
  if (record.mode !== 'wan') return;
  if (!config.alertEnabled) return;
  if (record.trigger === 'manual' && !config.alertOnManual) return;

  const shouldAlert = !record.ok || !evaluation.passed;
  if (!shouldAlert) return;

  const now = Date.now();
  const runtime = await readPersistedRuntime();
  const cooldownMs = config.alertCooldownMinutes * 60_000;
  if (runtime.lastAlertAt !== null && now - runtime.lastAlertAt < cooldownMs) {
    return;
  }

  const triggerLabel = record.trigger === 'scheduled' ? '定时测速' : '按需测速';
  const title = !record.ok
    ? `⚠️ 宽带${triggerLabel}失败`
    : `⚠️ 宽带${triggerLabel}未达标（↓${record.downMbps ?? '--'} / ↑${record.upMbps ?? '--'} Mbps）`;
  const lines = !record.ok
    ? [
      `### ${triggerLabel}未能完成`,
      `- 原因：${record.error || '节点响应超时或网络异常'}`,
    ]
    : [
      `### 测速指标触发阈值告警`,
      ...evaluation.breaches.map((item) => `- ${item.message}`),
      `- 下行：${record.downMbps ?? '--'} Mbps · 上行：${record.upMbps ?? '--'} Mbps · 延迟：${record.latencyMs ?? '--'} ms`,
      ...(record.server ? [`- 节点：${record.server}`] : []),
    ];

  const summary = !record.ok
    ? (record.error || '测速失败')
    : evaluation.breaches.map((item) => item.message).join('；');

  try {
    const hasBark = Boolean(await getSystemBarkKey());
    if (hasBark) {
      await sendMessageByBark(title, lines, { group: 'speedtest', level: 'timeSensitive' });
    }
    await writePersistedRuntime({
      lastAlertAt: now,
      lastAlertSummary: summary,
    });
  } catch (error) {
    console.error('测速阈值告警推送失败:', error);
  }
}

// ---- LAN 并发限流与历史保存 ----

export function acquireLanSpeedSlot(): (() => void) | null {
  const state = getState();
  if (state.lanActiveCount >= MAX_LAN_CONCURRENCY) return null;
  state.lanActiveCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.lanActiveCount = Math.max(0, state.lanActiveCount - 1);
  };
}

const lanRecordInputSchema = z.object({
  downMbps: z.number().finite().positive().max(100_000),
  upMbps: z.number().finite().positive().max(100_000),
  latencyMs: z.number().finite().nonnegative().max(10_000),
  jitterMs: z.number().finite().nonnegative().max(10_000).default(0),
  downBytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024).optional(),
  upBytes: z.number().int().positive().max(2 * 1024 * 1024 * 1024).optional(),
  target: z.string().trim().max(120).optional(),
  downSamples: z.array(z.object({
    ms: z.number().finite().nonnegative().max(180_000),
    mbps: z.number().finite().nonnegative().max(100_000),
  })).max(240).optional(),
  upSamples: z.array(z.object({
    ms: z.number().finite().nonnegative().max(180_000),
    mbps: z.number().finite().nonnegative().max(100_000),
  })).max(240).optional(),
});

export async function recordLanSpeedtest(rawInput: unknown): Promise<SpeedtestRecord> {
  const parsed = lanRecordInputSchema.parse(rawInput);
  const record: SpeedtestRecord = {
    id: randomUUID(),
    mode: 'lan',
    trigger: 'manual',
    ok: true,
    downMbps: round1(parsed.downMbps),
    upMbps: round1(parsed.upMbps),
    latencyMs: round1(parsed.latencyMs),
    jitterMs: round1(parsed.jitterMs),
    downBytes: parsed.downBytes,
    upBytes: parsed.upBytes,
    server: parsed.target || 'HomeOps',
    target: parsed.target || 'HomeOps',
    source: 'browser-lan',
    downSamples: compactSamples(parsed.downSamples),
    upSamples: compactSamples(parsed.upSamples),
    error: null,
    createdAt: Date.now(),
  };
  return appendSpeedtestHistory(record);
}

// ---- Mihomo / Nikki 代理测速控制（仅限已配置局域网 OpenWrt 控制器） ----

interface MihomoControllerAccess {
  host: string;
  apiPort: string;
  mixedPort: number;
  secret: string;
}

const mihomoProxyEntrySchema = z.object({
  name: z.string(),
  type: z.string().catch(''),
  alive: z.boolean().optional(),
  all: z.array(z.string()).optional(),
  now: z.string().catch(''),
  history: z.array(z.object({ delay: z.number(), time: z.string().optional() })).catch([]),
});

async function resolveLanOpenWrtHost(): Promise<string> {
  const configured = await getResolvedAppSetting('OPENWRT_ROUTER_URL');
  const url = new URL(String(configured || ''));
  if (
    isIP(url.hostname) !== 4
    || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)
    || url.protocol !== 'http:'
    || url.username
    || url.password
  ) {
    throw new Error('未配置局域网 OpenWrt 地址');
  }
  return url.hostname;
}

async function resolveMihomoControllerAccess(): Promise<MihomoControllerAccess> {
  const netdashConfig = await getNetDashConfig();
  if (netdashConfig.routerSource !== 'openwrt' || netdashConfig.enabledSections['nikki-panel'] === false) {
    throw new Error('当前未启用 OpenWrt Nikki 代理数据源');
  }
  const host = await resolveLanOpenWrtHost();
  const [listen, secretRes] = await executeOpenWrtUbus((_call, _state, batchCall) => batchCall([
    { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option: 'api_listen' } },
    { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option: 'api_secret' } },
  ]));
  const apiPort = String(listen.value ?? '').match(/:(\d{1,5})$/)?.[1];
  const secret = typeof secretRes.value === 'string' ? secretRes.value : '';
  if (!apiPort || !secret) {
    throw new Error('OpenWrt Nikki (Mihomo) 控制器未启用');
  }
  const configRes = await fetch(`http://${host}:${apiPort}/configs`, {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(3_000),
    headers: { Authorization: `Bearer ${secret}` },
  });
  if (!configRes.ok) throw new Error('无法读取 Mihomo 运行配置');
  const parsed = z.object({
    'allow-lan': z.boolean().optional(),
    'mixed-port': z.number().int().min(0).max(65535).optional(),
  }).parse(await configRes.json());
  if (!parsed['allow-lan'] || !parsed['mixed-port']) {
    throw new Error('Mihomo 未开启 allow-lan 或 mixed-port，暂不支持代理吞吐测速');
  }
  return { host, apiPort, mixedPort: parsed['mixed-port'], secret };
}

async function mihomoFetchJson(
  access: MihomoControllerAccess,
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<{ status: number; data: unknown }> {
  const timeoutMs = init?.timeoutMs ?? 4_000;
  const response = await fetch(`http://${access.host}:${access.apiPort}${path}`, {
    ...init,
    cache: 'no-store',
    redirect: 'error',
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${access.secret}`,
      ...(init?.headers ?? {}),
    },
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { status: response.status, data };
}

type MihomoProxyEntry = z.infer<typeof mihomoProxyEntrySchema>;

async function fetchMihomoProxies(access: MihomoControllerAccess): Promise<Map<string, MihomoProxyEntry>> {
  const { status, data } = await mihomoFetchJson(access, '/proxies');
  if (status < 200 || status >= 300 || !isRecord(data) || !isRecord(data.proxies)) {
    throw new Error('读取 Mihomo 节点列表失败');
  }
  const map = new Map<string, MihomoProxyEntry>();
  for (const [key, value] of Object.entries(data.proxies)) {
    const parsed = mihomoProxyEntrySchema.safeParse(value);
    if (parsed.success) map.set(key, parsed.data);
  }
  return map;
}

export async function getSpeedtestProxyContext(configuredGroup?: string): Promise<SpeedtestProxyContext> {
  const groupName = (configuredGroup ?? (await getSpeedtestConfig()).proxyGroup).trim();
  try {
    const access = await resolveMihomoControllerAccess();
    const proxies = await fetchMihomoProxies(access);
    const speedGroupEntry = groupName ? proxies.get(groupName) : undefined;
    const speedGroupMembers = new Set(speedGroupEntry?.all ?? []);
    const selectorGroups: string[] = [];
    const nodes: SpeedtestProxyNodeOption[] = [];

    for (const entry of proxies.values()) {
      const isGroup = Array.isArray(entry.all) && entry.all.length > 0;
      if (isGroup && entry.type.toLowerCase() === 'selector') {
        selectorGroups.push(entry.name);
      }
      if (['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE'].includes(entry.name)) continue;
      const latestDelay = entry.history.at(-1)?.delay;
      nodes.push({
        name: entry.name,
        type: entry.type,
        alive: entry.alive !== false,
        delayMs: typeof latestDelay === 'number' && latestDelay > 0 ? latestDelay : null,
        isGroup,
        now: entry.now || undefined,
        members: isGroup ? entry.all : undefined,
        inSpeedGroup: speedGroupMembers.has(entry.name),
      });
    }

    nodes.sort((a, b) => {
      if (a.isGroup !== b.isGroup) return a.isGroup ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    return {
      available: true,
      reason: null,
      configuredGroup: groupName,
      hasConfiguredGroup: Boolean(speedGroupEntry && Array.isArray(speedGroupEntry.all)),
      selectorGroups: selectorGroups.sort((a, b) => a.localeCompare(b, 'zh-CN')),
      nodes,
    };
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message : 'OpenWrt Nikki (Mihomo) 不可用',
      configuredGroup: groupName,
      hasConfiguredGroup: false,
      selectorGroups: [],
      nodes: [],
    };
  }
}

function resolveProxyTarget(
  proxies: Map<string, MihomoProxyEntry>,
  target: string,
  speedGroupName: string,
): { resolvedLeaf: string; speedTarget: string; prevSelected: string } {
  let resolvedLeaf = target;
  for (let hop = 0; hop < 6; hop += 1) {
    const entry = proxies.get(resolvedLeaf);
    if (!entry || !entry.now) break;
    resolvedLeaf = entry.now;
  }
  const speedGroup = speedGroupName ? proxies.get(speedGroupName) : undefined;
  if (!speedGroup || !Array.isArray(speedGroup.all)) {
    return { resolvedLeaf, speedTarget: '', prevSelected: '' };
  }
  const prevSelected = speedGroup.now;
  if (speedGroup.all.includes(target)) {
    return { resolvedLeaf, speedTarget: target, prevSelected };
  }
  if (resolvedLeaf && resolvedLeaf !== target && speedGroup.all.includes(resolvedLeaf)) {
    return { resolvedLeaf, speedTarget: resolvedLeaf, prevSelected };
  }
  return { resolvedLeaf, speedTarget: '', prevSelected };
}

async function measureMihomoNodeDelay(
  access: MihomoControllerAccess,
  nodeName: string,
  signal?: AbortSignal,
): Promise<number | null> {
  const samples: number[] = [];
  for (let i = 0; i < 2; i += 1) {
    if (signal?.aborted) return null;
    try {
      const { status, data } = await mihomoFetchJson(
        access,
        `/proxies/${encodeURIComponent(nodeName)}/delay?timeout=5000&url=${encodeURIComponent('https://www.gstatic.com/generate_204')}`,
        { timeoutMs: 6_000, signal },
      );
      if (status >= 200 && status < 300 && isRecord(data)) {
        const delay = typeof data.delay === 'number' ? data.delay : Number(data.delay);
        if (Number.isFinite(delay) && delay > 0) samples.push(delay);
      }
    } catch {
      // 单次探活失败允许回退
    }
  }
  if (samples.length === 0) return null;
  return round1(samples.reduce((sum, item) => sum + item, 0) / samples.length);
}

async function switchMihomoSpeedGroup(
  access: MihomoControllerAccess,
  speedGroup: string,
  speedTarget: string,
  prevSelected: string,
): Promise<(() => Promise<void>) | null> {
  const { status } = await mihomoFetchJson(
    access,
    `/proxies/${encodeURIComponent(speedGroup)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: speedTarget }),
      timeoutMs: 3_000,
    },
  );
  if (status < 200 || status >= 300) return null;

  return async () => {
    try {
      if (!prevSelected || prevSelected === speedTarget) return;
      const check = await mihomoFetchJson(access, `/proxies/${encodeURIComponent(speedGroup)}`, { timeoutMs: 3_000 });
      const currentNow = isRecord(check.data) && typeof check.data.now === 'string' ? check.data.now : '';
      if (currentNow === speedTarget) {
        await mihomoFetchJson(access, `/proxies/${encodeURIComponent(speedGroup)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: prevSelected }),
          timeoutMs: 3_000,
        });
      }
    } catch (error) {
      console.error('恢复 Mihomo 测速策略组失败:', error);
    }
  };
}

// ---- Go 辅助子进程调用封装 ----

async function spawnSpeedtestWorker(options: {
  args: string[];
  stdinJson?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  onLine: (parsed: Record<string, unknown>) => void;
}): Promise<{ exitCode: number | null; stderr: string; aborted: boolean }> {
  const helper = resolveSpeedtestHelper();
  if (!helper.available) {
    throw new Error('内置测速辅助程序尚未构建，请运行 bash scripts/build-speedtest-helper.sh');
  }

  return new Promise((resolve, reject) => {
    const child = spawn(/* turbopackIgnore: true */ helper.path, options.args, {
      stdio: 'pipe',
      env: {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: process.env.HOME ?? '/tmp',
        TZ: 'Asia/Shanghai',
      },
    });

    let settled = false;
    let aborted = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const terminate = (isAbort: boolean) => {
      if (isAbort) aborted = true;
      if (child.killed || child.exitCode !== null) return;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer ??= setTimeout(() => {
        if (child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 2_000);
      killTimer.unref();
    };

    const hardTimer = setTimeout(() => terminate(false), options.timeoutMs);
    hardTimer.unref();

    const onAbort = () => terminate(true);
    if (options.signal) {
      if (options.signal.aborted) {
        terminate(true);
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    const cleanup = () => {
      clearTimeout(hardTimer);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutBuf += chunk;
      let newlineIndex = stdoutBuf.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = stdoutBuf.slice(0, newlineIndex).trim();
        stdoutBuf = stdoutBuf.slice(newlineIndex + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as unknown;
            if (isRecord(parsed)) options.onLine(parsed);
          } catch {
            // 忽略非 JSON 行
          }
        }
        newlineIndex = stdoutBuf.indexOf('\n');
      }
      if (stdoutBuf.length > 256 * 1024) {
        stdoutBuf = stdoutBuf.slice(-64 * 1024);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderrBuf.length < 4096) stderrBuf += chunk.slice(0, 4096 - stderrBuf.length);
    });

    child.on('error', (error) => {
      cleanup();
      if (settled) return;
      settled = true;
      reject(error);
    });

    child.on('close', (code) => {
      cleanup();
      const tail = stdoutBuf.trim();
      if (tail) {
        try {
          const parsed = JSON.parse(tail) as unknown;
          if (isRecord(parsed)) options.onLine(parsed);
        } catch {
          // ignore
        }
      }
      if (settled) return;
      settled = true;
      resolve({ exitCode: code, stderr: stderrBuf.trim(), aborted });
    });

    if (options.stdinJson !== undefined) {
      child.stdin.write(options.stdinJson, 'utf8');
    }
    child.stdin.end();
  });
}

function acquireBandwidthSlot(
  mode: SpeedtestMode,
  trigger: SpeedtestTrigger,
  target?: string,
): { run: SpeedtestActiveRun; release: () => void } | null {
  const state = getState();
  if (state.activeRun) return null;
  const run: SpeedtestActiveRun = {
    id: randomUUID(),
    mode,
    trigger,
    startedAt: Date.now(),
    target,
  };
  state.activeRun = run;
  let released = false;
  return {
    run,
    release: () => {
      if (released) return;
      released = true;
      if (state.activeRun?.id === run.id) state.activeRun = null;
    },
  };
}

export function getActiveSpeedtestRun(): SpeedtestActiveRun | null {
  return getState().activeRun;
}

// ---- WAN 测速执行 ----

export interface RunWanSpeedtestOptions {
  trigger?: SpeedtestTrigger;
  serverId?: string;
  signal?: AbortSignal;
  onEvent?: (event: SpeedtestStreamEvent) => void;
}

export async function runWanSpeedtest(options: RunWanSpeedtestOptions = {}): Promise<SpeedtestRecord> {
  const trigger = options.trigger ?? 'manual';
  const config = await getSpeedtestConfig();
  const slot = acquireBandwidthSlot('wan', trigger);
  if (!slot) {
    throw new Error('已有测速任务正在进行中，请稍候再试');
  }

  const downSamples: SpeedSample[] = [];
  const upSamples: SpeedSample[] = [];
  let donePayload: Record<string, unknown> | null = null;
  let workerError = '';

  const effectiveServerId = options.serverId !== undefined && /^\d{1,12}$/.test(options.serverId.trim())
    ? options.serverId.trim()
    : config.preferredServerId;

  const siteJson = JSON.stringify({
    serverId: effectiveServerId,
    preferredRegions: config.preferredRegions,
  });

  try {
    options.onEvent?.({
      phase: 'ping',
      message: effectiveServerId
        ? `正在连接指定节点 #${effectiveServerId}...`
        : '正在优选同运营商高速测速节点...',
    });

    const execResult = await spawnSpeedtestWorker({
      args: ['--wan-worker'],
      stdinJson: siteJson,
      timeoutMs: WAN_TIMEOUT_MS,
      signal: options.signal,
      onLine: (event) => {
        const phase = typeof event.phase === 'string' ? event.phase : '';
        if (phase === 'retry') {
          downSamples.length = 0;
          upSamples.length = 0;
          donePayload = null;
          options.onEvent?.({
            phase: 'retry',
            message: typeof event.message === 'string' ? event.message : '主节点超时，正在优选自动节点...',
          });
        } else if (phase === 'ping') {
          options.onEvent?.({
            phase: 'ping',
            message: typeof event.message === 'string' ? event.message : '正在探测延迟...',
            ms: typeof event.ms === 'number' ? event.ms : undefined,
          });
        } else if (phase === 'down' && typeof event.mbps === 'number') {
          const ms = typeof event.ms === 'number' ? event.ms : (downSamples.at(-1)?.ms ?? 0) + 200;
          downSamples.push({ ms, mbps: event.mbps });
          options.onEvent?.({ phase: 'down', ms, mbps: event.mbps });
        } else if (phase === 'up' && typeof event.mbps === 'number') {
          const ms = typeof event.ms === 'number' ? event.ms : (upSamples.at(-1)?.ms ?? 0) + 200;
          upSamples.push({ ms, mbps: event.mbps });
          options.onEvent?.({ phase: 'up', ms, mbps: event.mbps });
        } else if (phase === 'done' && isRecord(event.result)) {
          donePayload = event.result;
        } else if (phase === 'error' && typeof event.error === 'string') {
          workerError = event.error;
        }
      },
    });

    if (execResult.aborted || options.signal?.aborted) {
      throw new Error('已取消测速');
    }

    const resultObj = donePayload as Record<string, unknown> | null;
    const hasResult = Boolean(resultObj && resultObj.hasResult === true);
    if (execResult.exitCode !== 0 || !hasResult || !resultObj) {
      const errorMessage = workerError || '外网测速未完成，请稍后重试';
      if (trigger === 'scheduled') {
        const failedRecord: SpeedtestRecord = {
          id: slot.run.id,
          mode: 'wan',
          trigger,
          ok: false,
          downMbps: null,
          upMbps: null,
          latencyMs: null,
          jitterMs: null,
          server: effectiveServerId ? `节点 #${effectiveServerId}` : '自动优选',
          source: 'speedtest-go',
          error: errorMessage,
          thresholdPassed: false,
          thresholdBreaches: [errorMessage],
          createdAt: Date.now(),
        };
        await appendSpeedtestHistory(failedRecord);
        await maybeSendThresholdAlert(failedRecord, { passed: false, breaches: [] }, config);
      }
      throw new Error(errorMessage);
    }

    const downMbps = typeof resultObj.downMbps === 'number' ? round1(resultObj.downMbps) : null;
    const upMbps = typeof resultObj.upMbps === 'number' ? round1(resultObj.upMbps) : null;
    const latencyMs = typeof resultObj.latencyMs === 'number' ? round1(resultObj.latencyMs) : null;
    const jitterMs = typeof resultObj.jitterMs === 'number' ? round1(resultObj.jitterMs) : null;
    const downBytes = typeof resultObj.downBytes === 'number' && resultObj.downBytes > 0 ? Math.round(resultObj.downBytes) : undefined;
    const upBytes = typeof resultObj.upBytes === 'number' && resultObj.upBytes > 0 ? Math.round(resultObj.upBytes) : undefined;
    const server = typeof resultObj.server === 'string' ? resultObj.server : '';
    const isp = typeof resultObj.isp === 'string' ? resultObj.isp : undefined;

    const evaluation = evaluateSpeedtestThresholds(
      { ok: true, downMbps, upMbps, latencyMs },
      config,
    );

    const record: SpeedtestRecord = {
      id: slot.run.id,
      mode: 'wan',
      trigger,
      ok: true,
      downMbps,
      upMbps,
      latencyMs,
      jitterMs,
      downBytes,
      upBytes,
      server: server || '自动节点',
      isp,
      source: 'speedtest-go',
      downSamples: compactSamples(downSamples),
      upSamples: compactSamples(upSamples),
      error: null,
      thresholdPassed: evaluation.passed,
      thresholdBreaches: evaluation.breaches.map((item) => item.message),
      createdAt: Date.now(),
    };

    const saved = await appendSpeedtestHistory(record);
    await maybeSendThresholdAlert(saved, evaluation, config);
    options.onEvent?.({
      phase: 'done',
      record: saved,
      thresholdPassed: evaluation.passed,
      thresholdBreaches: saved.thresholdBreaches,
    });
    return saved;
  } finally {
    slot.release();
  }
}

// ---- Proxy 代理测速执行 ----

export interface RunProxySpeedtestOptions {
  node?: string;
  streams?: number;
  source?: SpeedtestProxySource;
  trigger?: SpeedtestTrigger;
  signal?: AbortSignal;
  onEvent?: (event: SpeedtestStreamEvent) => void;
}

export async function runProxySpeedtest(options: RunProxySpeedtestOptions = {}): Promise<SpeedtestRecord> {
  const trigger = options.trigger ?? 'manual';
  const config = await getSpeedtestConfig();
  const target = (options.node ?? CURRENT_PROXY_TARGET).trim() || CURRENT_PROXY_TARGET;
  const streams = clampInt(options.streams ?? config.proxyStreams, 1, 8, config.proxyStreams);
  const sourcePref = normalizeProxySource(options.source ?? config.proxySource);

  const slot = acquireBandwidthSlot('proxy', trigger, target);
  if (!slot) {
    throw new Error('已有测速任务正在进行中，请稍候再试');
  }

  let restoreGroup: (() => Promise<void>) | null = null;
  try {
    const access = await resolveMihomoControllerAccess();
    const isCurrentExit = target === CURRENT_PROXY_TARGET;
    let resolvedLeaf = isCurrentExit ? '当前代理出口' : target;
    let latencyMs: number | null = null;
    let canMeasureThroughput = isCurrentExit;

    if (!isCurrentExit) {
      const proxies = await fetchMihomoProxies(access);
      if (!proxies.has(target)) {
        throw new Error(`未找到代理节点：${target}`);
      }
      const resolved = resolveProxyTarget(proxies, target, config.proxyGroup);
      resolvedLeaf = resolved.resolvedLeaf || target;

      options.onEvent?.({
        phase: 'ping',
        message: `正在探测 ${resolvedLeaf} 延迟...`,
        resolvedNode: resolvedLeaf,
      });

      latencyMs = await measureMihomoNodeDelay(access, resolvedLeaf, options.signal);
      if (options.signal?.aborted) throw new Error('已取消测速');

      if (latencyMs !== null) {
        options.onEvent?.({ phase: 'ping_done', latencyMs, resolvedNode: resolvedLeaf });
      }

      if (resolved.speedTarget && config.proxyGroup) {
        restoreGroup = await switchMihomoSpeedGroup(
          access,
          config.proxyGroup,
          resolved.speedTarget,
          resolved.prevSelected,
        );
        canMeasureThroughput = Boolean(restoreGroup);
      } else {
        canMeasureThroughput = false;
      }
    } else {
      options.onEvent?.({
        phase: 'ping',
        message: `正在通过 Mihomo 混合端口 (${access.host}:${access.mixedPort}) 建立测速连接...`,
      });
    }

    if (!canMeasureThroughput) {
      if (latencyMs === null) {
        throw new Error(
          config.proxyGroup
            ? `节点 ${target} 不在测速策略组「${config.proxyGroup}」中且延迟探测失败`
            : `未配置 Mihomo 测速策略组，且节点 ${target} 延迟探测失败；可选择「当前代理出口」直接测吞吐`,
        );
      }
      const label = resolvedLeaf !== target ? `${target} → ${resolvedLeaf}` : target;
      const latencyOnlyRecord: SpeedtestRecord = {
        id: slot.run.id,
        mode: 'proxy',
        trigger,
        ok: true,
        downMbps: null,
        upMbps: null,
        latencyMs,
        jitterMs: null,
        server: label,
        target: label,
        source: 'mihomo-delay',
        error: config.proxyGroup
          ? `该节点未加入策略组「${config.proxyGroup}」，仅完成延迟探测`
          : '未配置专用测速策略组，仅完成延迟探测（选「当前代理出口」可测吞吐）',
        createdAt: Date.now(),
      };
      const saved = await appendSpeedtestHistory(latencyOnlyRecord);
      options.onEvent?.({ phase: 'done', record: saved });
      return saved;
    }

    const downSamples: SpeedSample[] = [];
    const upSamples: SpeedSample[] = [];
    let workerResult: Record<string, unknown> | null = null;
    let workerError = '';

    const proxyWorkerCfg = JSON.stringify({
      proxyUrl: `http://${access.host}:${access.mixedPort}`,
      streams,
      sourcePref,
      skipMeta: false,
      skipUpload: false,
    });

    const execResult = await spawnSpeedtestWorker({
      args: ['--proxy-worker'],
      stdinJson: proxyWorkerCfg,
      timeoutMs: PROXY_TIMEOUT_MS,
      signal: options.signal,
      onLine: (event) => {
        const phase = typeof event.phase === 'string' ? event.phase : '';
        if (phase === 'meta' && isRecord(event.meta)) {
          options.onEvent?.({
            phase: 'meta',
            exitIp: typeof event.meta.exitIp === 'string' ? event.meta.exitIp : undefined,
            exitColo: typeof event.meta.colo === 'string' ? event.meta.colo : undefined,
            exitOrg: typeof event.meta.asOrg === 'string' ? event.meta.asOrg : undefined,
            streams,
          });
        } else if (phase === 'down' && typeof event.mbps === 'number') {
          const ms = typeof event.ms === 'number' ? event.ms : (downSamples.at(-1)?.ms ?? 0) + 220;
          downSamples.push({ ms, mbps: event.mbps });
          options.onEvent?.({
            phase: 'down',
            ms,
            mbps: event.mbps,
            avgMbps: typeof event.avgMbps === 'number' ? event.avgMbps : undefined,
            streams,
          });
        } else if (phase === 'up' && typeof event.mbps === 'number') {
          const ms = typeof event.ms === 'number' ? event.ms : (upSamples.at(-1)?.ms ?? 0) + 220;
          upSamples.push({ ms, mbps: event.mbps });
          options.onEvent?.({ phase: 'up', ms, mbps: event.mbps });
        } else if (phase === 'done' && isRecord(event.result)) {
          workerResult = event.result;
        } else if (phase === 'error' && typeof event.error === 'string') {
          workerError = event.error;
        }
      },
    });

    if (execResult.aborted || options.signal?.aborted) {
      throw new Error('已取消代理测速');
    }
    const resultObj = workerResult as Record<string, unknown> | null;
    if (execResult.exitCode !== 0 || !resultObj) {
      throw new Error(workerError || '代理吞吐测速失败，请切换节点或测速源重试');
    }

    const downObj = isRecord(resultObj.down) ? resultObj.down : {};
    const upObj = isRecord(resultObj.up) ? resultObj.up : {};
    const metaObj = isRecord(resultObj.meta) ? resultObj.meta : {};

    const downOk = downObj.throughputOk === true;
    const upOk = upObj.upOk === true;
    const downMbps = downOk && typeof downObj.downMbps === 'number' ? round1(downObj.downMbps) : null;
    const upMbps = upOk && typeof upObj.upMbps === 'number' ? round1(upObj.upMbps) : null;
    if (downMbps === null && upMbps === null) {
      throw new Error('代理吞吐测速未获取到有效速率，请检查代理链路或切换测速源');
    }

    const label = isCurrentExit
      ? '当前代理出口'
      : resolvedLeaf !== target
        ? `${target} → ${resolvedLeaf}`
        : target;
    const usedSource = typeof downObj.usedSource === 'string' && downObj.usedSource
      ? `${downObj.usedSource}-proxy`
      : `${sourcePref}-proxy`;

    const record: SpeedtestRecord = {
      id: slot.run.id,
      mode: 'proxy',
      trigger,
      ok: true,
      downMbps,
      upMbps,
      latencyMs,
      jitterMs: null,
      downBytes: typeof downObj.totalBytes === 'number' && downObj.totalBytes > 0 ? Math.round(downObj.totalBytes) : undefined,
      upBytes: typeof upObj.totalBytes === 'number' && upObj.totalBytes > 0 ? Math.round(upObj.totalBytes) : undefined,
      server: label,
      target: label,
      source: usedSource,
      exitIp: typeof metaObj.exitIp === 'string' && metaObj.exitIp ? metaObj.exitIp : undefined,
      exitColo: typeof metaObj.colo === 'string' && metaObj.colo ? metaObj.colo : undefined,
      exitOrg: typeof metaObj.asOrg === 'string' && metaObj.asOrg ? metaObj.asOrg : undefined,
      downSamples: compactSamples(downSamples),
      upSamples: compactSamples(upSamples),
      error: null,
      createdAt: Date.now(),
    };

    const saved = await appendSpeedtestHistory(record);
    options.onEvent?.({ phase: 'done', record: saved });
    return saved;
  } finally {
    if (restoreGroup) await restoreGroup();
    slot.release();
  }
}

// ---- 聚合查询与首页 Widget 适配器 ----

export async function getSpeedtestDashboard(options?: {
  mode?: SpeedtestMode | 'all';
  limit?: number;
  canEdit?: boolean;
}): Promise<SpeedtestDashboardResponse> {
  const [config, allHistory, proxy] = await Promise.all([
    getSpeedtestConfig(),
    readHistoryRecords(),
    getSpeedtestProxyContext(),
  ]);
  const runtime = await getSpeedtestRuntimeState(config);
  const mode = options?.mode ?? 'all';
  const limit = clampInt(options?.limit ?? 100, 1, 500, 100);
  const history = (mode === 'all' ? allHistory : allHistory.filter((item) => item.mode === mode)).slice(0, limit);

  const findLatest = (targetMode: SpeedtestMode): SpeedtestRecord | null =>
    allHistory.find((item) => item.mode === targetMode && item.ok)
    ?? allHistory.find((item) => item.mode === targetMode)
    ?? null;

  const latestByMode: Record<SpeedtestMode, SpeedtestRecord | null> = {
    wan: findLatest('wan'),
    lan: findLatest('lan'),
    proxy: findLatest('proxy'),
  };

  return {
    config,
    latestWan: latestByMode.wan,
    latestByMode,
    history,
    runtime,
    activeRun: getActiveSpeedtestRun(),
    helper: resolveSpeedtestHelper(),
    proxy,
    canEdit: options?.canEdit ?? false,
  };
}

export async function getLatestWanSpeedtestForWidget(): Promise<{
  samples: Array<{ ping: number; download: number; upload: number; created: string }>;
  thresholds: { download: number | null; upload: number | null; maxLatencyMs: number | null };
}> {
  const [config, history] = await Promise.all([
    getSpeedtestConfig(),
    readHistoryRecords(),
  ]);
  const wanRecords = history.filter((item) => item.mode === 'wan').slice(0, 5);
  const samples = wanRecords.map((item) => ({
    ping: item.ok && item.latencyMs !== null ? item.latencyMs : 0,
    download: item.ok && item.downMbps !== null ? item.downMbps : 0,
    upload: item.ok && item.upMbps !== null ? item.upMbps : 0,
    created: new Date(item.createdAt).toISOString(),
  }));
  return {
    samples,
    thresholds: {
      download: config.minDownloadMbps,
      upload: config.minUploadMbps,
      maxLatencyMs: config.maxLatencyMs,
    },
  };
}

// ---- 后台定时测速调度器（由 instrumentation.ts 显式注册，禁止 import-time 启动） ----

async function runScheduledTick(): Promise<void> {
  const state = getState();
  if (state.schedulerTickInFlight) return;
  state.schedulerTickInFlight = true;
  try {
    if (!await isFeatureEnabled('netdash')) return;
    const config = await getSpeedtestConfig();
    if (!config.scheduleEnabled) return;
    if (state.activeRun) return;

    const helper = resolveSpeedtestHelper();
    if (!helper.available) {
      if (!state.missingHelperWarned) {
        state.missingHelperWarned = true;
        console.warn('[netdash-speedtest] 定时测速跳过：未找到内置测速程序', helper.path);
      }
      return;
    }
    state.missingHelperWarned = false;

    const runtime = await readPersistedRuntime();
    const intervalMs = config.scheduleIntervalMinutes * 60_000;
    const now = Date.now();
    if (runtime.lastScheduledRunAt !== null && now - runtime.lastScheduledRunAt < intervalMs) {
      return;
    }

    await writePersistedRuntime({ lastScheduledRunAt: now });
    try {
      await runWanSpeedtest({ trigger: 'scheduled' });
      await writePersistedRuntime({
        lastScheduledRunAt: Date.now(),
        lastScheduledStatus: 'ok',
        lastScheduledError: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '定时测速执行失败';
      console.error('[netdash-speedtest] 定时测速失败:', message);
      await writePersistedRuntime({
        lastScheduledRunAt: Date.now(),
        lastScheduledStatus: 'error',
        lastScheduledError: message,
      });
    }
  } catch (error) {
    console.error('[netdash-speedtest] 调度巡检异常:', error);
  } finally {
    state.schedulerTickInFlight = false;
  }
}

/**
 * 注册内置定时宽带测速后台调度器（幂等）。
 * 仅供 src/instrumentation.ts 在生产后台任务启用且 netdash 开启时调用。
 */
export function ensureNetDashSpeedtestScheduler(): void {
  const state = getState();
  if (state.schedulerTimer) return;
  state.schedulerTimer = setInterval(() => {
    void runScheduledTick();
  }, SCHEDULER_TICK_MS);
  state.schedulerTimer.unref();
}
