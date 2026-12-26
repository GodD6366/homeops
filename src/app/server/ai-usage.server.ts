import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoUsage } from '@/app/server/demo-usage.server';
import { resolveSharePool } from '@/app/ai-usage/share-pool';
import {
  getAiUsageConfig,
  DEFAULT_SUB2API_BASE_URL,
  type AiUsageConfig,
  type AiUsageSharePool,
} from '@/app/server/ai-usage-config.server';
import type { VehicleEnergyType } from '@/app/types/ai-usage.type';
import { selectAiUsageAccounts } from '@/app/server/ai-usage-query.server';
import { getOpenAiStatus } from '@/app/server/openai-status.server';
import type { OpenAiStatus } from '@/app/types/openai-status.type';

/**
 * sub2api 管理 API 客户端
 * 参考仓库：Wei-Shaw/sub2api（backend/internal/server/middleware/admin_auth.go）
 * 认证方式：x-api-key 请求头携带管理 API Key（admin- 开头）
 */

const REQUEST_TIMEOUT_MS = 20_000;
const RANKING_TIME_ZONE = 'Asia/Shanghai';
const RANKING_LIMIT = 10;
const GROUP_KEY_PAGE_SIZE = 100;
const RANKING_CONCURRENCY = 4;

export interface AiUsageSourceResult<T> {
  ok: boolean;
  data: T | null;
  error: string | null;
}

/** 账号 30 天历史单日统计 */
export interface AccountHistoryPoint {
  date: string;
  label: string;
  requests: number;
  tokens: number;
  cost: number;
  actualCost: number;
  userCost: number;
}

export interface AccountSummary {
  days: number;
  actualDaysUsed: number;
  totalCost: number;
  totalUserCost: number;
  totalStandardCost: number;
  totalRequests: number;
  totalTokens: number;
  avgDailyCost: number;
  avgDailyRequests: number;
  avgDailyTokens: number;
  avgDurationMs: number;
  today: { date: string; cost: number; userCost: number; requests: number; tokens: number } | null;
  highestCostDay: { date: string; cost: number; requests: number } | null;
  highestRequestDay: { date: string; requests: number; cost: number } | null;
}

export interface AccountModelStat {
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  cost: number;
  actualCost: number;
}

export interface UsageWindow {
  utilization: number;
  resetsAt: string | null;
  remainingSeconds: number;
  windowStats: {
    requests: number;
    tokens: number;
    cost: number;
    standardCost: number;
    userCost: number;
  } | null;
}

export interface AccountUsageWindows {
  updatedAt: string | null;
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
}

export interface OpsRateSummary {
  current: number;
  peak: number;
  avg: number;
}

export interface OpsPercentiles {
  p50Ms: number | null;
  p90Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  avgMs: number | null;
  maxMs: number | null;
}

export interface OpsSystemMetrics {
  capturedAt: string | null;
  cpuUsagePercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  memoryUsagePercent: number;
  dbOk: boolean;
  redisOk: boolean;
  goroutineCount: number;
  accountSwitchCount: number;
}

export interface OpsThroughputPoint {
  bucketStart: string;
  requestCount: number;
  tokenConsumed: number;
  switchCount: number;
  qps: number;
  tps: number;
}

/** sub2api 运维监控近 1 小时快照（公开展示所需字段） */
export interface OpsDashboard {
  generatedAt: string | null;
  startTime: string | null;
  endTime: string | null;
  bucket: string;
  healthScore: number;
  successCount: number;
  errorCountTotal: number;
  businessLimitedCount: number;
  requestCountTotal: number;
  tokenConsumed: number;
  sla: number;
  errorRate: number;
  upstreamErrorRate: number;
  upstreamErrorCountExcluding429And529: number;
  upstream429Count: number;
  upstream529Count: number;
  qps: OpsRateSummary;
  tps: OpsRateSummary;
  duration: OpsPercentiles;
  ttft: OpsPercentiles;
  systemMetrics: OpsSystemMetrics | null;
  throughputTrend: OpsThroughputPoint[];
}

/** 账号面板聚合数据 */
export interface AccountDashboard {
  id: number;
  label: string;
  energyType: VehicleEnergyType;
  summary: AccountSummary | null;
  history: AccountHistoryPoint[];
  models: AccountModelStat[];
  windows: AccountUsageWindows | null;
}

/** API Key 每日趋势点（对外不含 apiKeyId） */
export interface KeyTrendPoint {
  date: string;
  requests: number;
  tokens: number;
}

/** API Key 用量（今日/累计 + 每日趋势） */
export interface KeyUsageTrendPoint {
  date: string;
  apiKeyId: number;
  requests: number;
  tokens: number;
}

export interface KeyDashboard {
  id: number;
  label: string;
  status: string;
  /** 分组仅命中一个监控账号时的明确归属 */
  accountId?: number;
  accountSource?: 'group';
  /** Key 所在分组 ID */
  groupId?: number;
  /** 分组名称 */
  groupName?: string;
  /** 同组的监控账号；共享 Key 会在这些车辆的详情中复用展示 */
  groupCandidates?: number[];
  todayActualCost: number;
  totalActualCost: number;
  trend: KeyTrendPoint[];
}

export interface UsageRankingItem {
  keyId: number;
  label: string;
  actualCost: number;
  requests: number;
  tokens: number;
}

export interface UsageRanking {
  startDate: string;
  endDate: string;
  totalActualCost: number;
  totalRequests: number;
  totalTokens: number;
  items: UsageRankingItem[];
}

export interface AiUsageRankings {
  daily: AiUsageSourceResult<UsageRanking>;
  weekly: AiUsageSourceResult<UsageRanking>;
}

export interface DiscoveredKeyRef {
  id: number;
  label: string;
  status: string;
  groupId: number;
  groupName: string;
  accountIds: number[];
}

export interface AiUsageAccountMeta {
  /** 上游停用账号或关闭调度；不与用量请求失败混淆。 */
  isDisabled?: boolean;
  id: number;
  name: string;
  /** 账号参与的分组 */
  groupIds: number[];
}

export interface KeyDiscoveryGroup {
  groupId: number;
  groupName: string;
  accountIds: number[];
  ok: boolean;
  keyCount: number;
  error: string | null;
}

export interface KeyDiscoveryStatus {
  status: 'ok' | 'degraded' | 'empty';
  totalKeys: number;
  groups: KeyDiscoveryGroup[];
  error: string | null;
}

type AiUsageAccountSnapshot = AiUsageSourceResult<AccountDashboard> & {
  poolId: string | null;
  poolName: string | null;
  isDisabled?: boolean;
};

export interface AiUsageDashboard {
  openaiStatus: OpenAiStatus;
  baseUrl: string;
  accounts: AiUsageAccountSnapshot[];
  keys: Array<AiUsageSourceResult<KeyDashboard>>;
  ops: AiUsageSourceResult<OpsDashboard>;
  rankings: AiUsageRankings;
  keyDiscovery: KeyDiscoveryStatus;
  updatedAt: number;
}

interface Sub2ApiErrorBody {
  code?: number | string;
  message?: string;
}

export async function requestJson(
  baseUrl: string,
  apiKey: string,
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  if (isDemoHome()) return demoUsage(path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
        ...(init.headers ?? {}),
      },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) {
      throw new Error(`sub2api ${path} 请求失败（HTTP ${response.status}）`);
    }
    const body = await response.json() as { code?: number | string; message?: string; data?: unknown };
    if (body.code !== 0) {
      const detail = (body as Sub2ApiErrorBody).message || '未知错误';
      throw new Error(`sub2api ${path} 返回错误：${detail}`);
    }
    return body.data;
  } finally {
    clearTimeout(timer);
  }
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toStringValue(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBoolean(value: unknown): boolean {
  return value === true;
}

function formatDateInTimeZone(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: RANKING_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

function parseKeyBreakdownUsage(raw: unknown): {
  actualCost: number;
  requests: number;
  tokens: number;
} {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const users = Array.isArray(data.users) ? data.users : [];
  return {
    actualCost: users.reduce((sum, item) => {
      const entry = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return sum + toNumber(entry.actual_cost);
    }, 0),
    requests: users.reduce((sum, item) => {
      const entry = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return sum + toNumber(entry.requests);
    }, 0),
    tokens: users.reduce((sum, item) => {
      const entry = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return sum + toNumber(entry.total_tokens);
    }, 0),
  };
}

function createRankingResult(
  items: UsageRankingItem[],
  startDate: string,
  endDate: string,
  error: string | null,
): AiUsageSourceResult<UsageRanking> {
  const sortedItems = items
    .sort((left, right) => right.actualCost - left.actualCost || right.tokens - left.tokens)
    .slice(0, RANKING_LIMIT);
  return {
    ok: error === null,
    data: {
      startDate,
      endDate,
      totalActualCost: items.reduce((sum, item) => sum + item.actualCost, 0),
      totalRequests: items.reduce((sum, item) => sum + item.requests, 0),
      totalTokens: items.reduce((sum, item) => sum + item.tokens, 0),
      items: sortedItems,
    },
    error,
  };
}

function buildDailyKeyRanking(
  keys: Array<AiUsageSourceResult<KeyDashboard>>,
  today: string,
): AiUsageSourceResult<UsageRanking> {
  const failedCount = keys.filter((key) => !key.ok).length;
  const items = keys.flatMap((key) => {
    if (!key.data) return [];
    const todayTrend = key.data.trend.find((point) => point.date.slice(0, 10) === today);
    return [{
      keyId: key.data.id,
      label: key.data.label,
      actualCost: key.data.todayActualCost,
      requests: todayTrend?.requests ?? 0,
      tokens: todayTrend?.tokens ?? 0,
    }];
  });
  const error = failedCount > 0 ? `${failedCount} 个监控 Key 数据不可用` : null;
  return createRankingResult(items, today, today, error);
}

async function fetchWeeklyKeyRanking(
  baseUrl: string,
  apiKey: string,
  keys: DiscoveredKeyRef[],
  startDate: string,
  endDate: string,
): Promise<AiUsageSourceResult<UsageRanking>> {
  if (keys.length === 0) return createRankingResult([], startDate, endDate, null);
  const results: Array<UsageRankingItem | null> = new Array(keys.length).fill(null);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(RANKING_CONCURRENCY, keys.length) }, async () => {
    while (cursor < keys.length) {
      const index = cursor;
      cursor += 1;
      const key = keys[index];
      try {
        const params = new URLSearchParams({
          start_date: startDate,
          end_date: endDate,
          api_key_id: String(key.id),
          limit: '50',
          timezone: RANKING_TIME_ZONE,
        });
        const raw = await requestJson(baseUrl, apiKey, `/admin/dashboard/user-breakdown?${params.toString()}`);
        results[index] = {
          keyId: key.id,
          label: key.label || `Key #${key.id}`,
          ...parseKeyBreakdownUsage(raw),
        };
      } catch {
        results[index] = null;
      }
    }
  });
  await Promise.all(workers);
  const items = results.filter((item): item is UsageRankingItem => item !== null);
  const failedCount = keys.length - items.length;
  const error = failedCount > 0 ? `${failedCount} 个监控 Key 周数据不可用` : null;
  return createRankingResult(items, startDate, endDate, error);
}

function parseOpsRateSummary(value: unknown): OpsRateSummary {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    current: toNumber(raw.current),
    peak: toNumber(raw.peak),
    avg: toNumber(raw.avg),
  };
}

function parseOpsPercentiles(value: unknown): OpsPercentiles {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return {
    p50Ms: toNullableNumber(raw.p50_ms),
    p90Ms: toNullableNumber(raw.p90_ms),
    p95Ms: toNullableNumber(raw.p95_ms),
    p99Ms: toNullableNumber(raw.p99_ms),
    avgMs: toNullableNumber(raw.avg_ms),
    maxMs: toNullableNumber(raw.max_ms),
  };
}

function parseOpsDashboard(raw: unknown): OpsDashboard {
  const snapshot = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const overview = snapshot.overview && typeof snapshot.overview === 'object'
    ? snapshot.overview as Record<string, unknown>
    : {};
  const trendRaw = snapshot.throughput_trend && typeof snapshot.throughput_trend === 'object'
    ? snapshot.throughput_trend as Record<string, unknown>
    : {};
  const systemRaw = overview.system_metrics && typeof overview.system_metrics === 'object'
    ? overview.system_metrics as Record<string, unknown>
    : null;
  const throughputTrend = Array.isArray(trendRaw.points)
    ? (trendRaw.points as unknown[]).map((item) => {
      const point = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return {
        bucketStart: toStringValue(point.bucket_start) ?? '',
        requestCount: toNumber(point.request_count),
        tokenConsumed: toNumber(point.token_consumed),
        switchCount: toNumber(point.switch_count),
        qps: toNumber(point.qps),
        tps: toNumber(point.tps),
      };
    })
    : [];

  return {
    generatedAt: toStringValue(snapshot.generated_at),
    startTime: toStringValue(overview.start_time),
    endTime: toStringValue(overview.end_time),
    bucket: toStringValue(trendRaw.bucket) ?? '1m',
    healthScore: toNumber(overview.health_score),
    successCount: toNumber(overview.success_count),
    errorCountTotal: toNumber(overview.error_count_total),
    businessLimitedCount: toNumber(overview.business_limited_count),
    requestCountTotal: toNumber(overview.request_count_total),
    tokenConsumed: toNumber(overview.token_consumed),
    sla: toNumber(overview.sla),
    errorRate: toNumber(overview.error_rate),
    upstreamErrorRate: toNumber(overview.upstream_error_rate),
    upstreamErrorCountExcluding429And529: toNumber(overview.upstream_error_count_excl_429_529),
    upstream429Count: toNumber(overview.upstream_429_count),
    upstream529Count: toNumber(overview.upstream_529_count),
    qps: parseOpsRateSummary(overview.qps),
    tps: parseOpsRateSummary(overview.tps),
    duration: parseOpsPercentiles(overview.duration),
    ttft: parseOpsPercentiles(overview.ttft),
    systemMetrics: systemRaw ? {
      capturedAt: toStringValue(systemRaw.created_at),
      cpuUsagePercent: toNumber(systemRaw.cpu_usage_percent),
      memoryUsedMb: toNumber(systemRaw.memory_used_mb),
      memoryTotalMb: toNumber(systemRaw.memory_total_mb),
      memoryUsagePercent: toNumber(systemRaw.memory_usage_percent),
      dbOk: toBoolean(systemRaw.db_ok),
      redisOk: toBoolean(systemRaw.redis_ok),
      goroutineCount: toNumber(systemRaw.goroutine_count),
      accountSwitchCount: toNumber(systemRaw.account_switch_count),
    } : null,
    throughputTrend,
  };
}

async function fetchOpsDashboard(
  baseUrl: string,
  apiKey: string,
): Promise<AiUsageSourceResult<OpsDashboard>> {
  try {
    const raw = await requestJson(
      baseUrl,
      apiKey,
      '/admin/ops/dashboard/snapshot-v2?time_range=1h&query_mode=auto',
    );
    return { ok: true, data: parseOpsDashboard(raw), error: null };
  } catch (error) {
    return {
      ok: false,
      data: null,
      error: error instanceof Error ? error.message : '运维监控数据拉取失败',
    };
  }
}

/** 解析 /admin/accounts/:id/stats 原始响应 */
function parseAccountStats(raw: unknown): {
  summary: AccountSummary;
  history: AccountHistoryPoint[];
  models: AccountModelStat[];
} {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const summaryRaw = data.summary && typeof data.summary === 'object'
    ? data.summary as Record<string, unknown>
    : {};
  const todayRaw = summaryRaw.today && typeof summaryRaw.today === 'object'
    ? summaryRaw.today as Record<string, unknown>
    : {};
  const highestCost = summaryRaw.highest_cost_day && typeof summaryRaw.highest_cost_day === 'object'
    ? summaryRaw.highest_cost_day as Record<string, unknown>
    : null;
  const highestRequests = summaryRaw.highest_request_day && typeof summaryRaw.highest_request_day === 'object'
    ? summaryRaw.highest_request_day as Record<string, unknown>
    : null;

  const summary: AccountSummary = {
    days: toNumber(summaryRaw.days),
    actualDaysUsed: toNumber(summaryRaw.actual_days_used),
    totalCost: toNumber(summaryRaw.total_cost),
    totalUserCost: toNumber(summaryRaw.total_user_cost),
    totalStandardCost: toNumber(summaryRaw.total_standard_cost),
    totalRequests: toNumber(summaryRaw.total_requests),
    totalTokens: toNumber(summaryRaw.total_tokens),
    avgDailyCost: toNumber(summaryRaw.avg_daily_cost),
    avgDailyRequests: toNumber(summaryRaw.avg_daily_requests),
    avgDailyTokens: toNumber(summaryRaw.avg_daily_tokens),
    avgDurationMs: toNumber(summaryRaw.avg_duration_ms),
    today: Object.keys(todayRaw).length > 0 ? {
      date: toStringValue(todayRaw.date) ?? '',
      cost: toNumber(todayRaw.cost),
      userCost: toNumber(todayRaw.user_cost),
      requests: toNumber(todayRaw.requests),
      tokens: toNumber(todayRaw.tokens),
    } : null,
    highestCostDay: highestCost ? {
      date: toStringValue(highestCost.date) ?? '',
      cost: toNumber(highestCost.cost),
      requests: toNumber(highestCost.requests),
    } : null,
    highestRequestDay: highestRequests ? {
      date: toStringValue(highestRequests.date) ?? '',
      requests: toNumber(highestRequests.requests),
      cost: toNumber(highestRequests.cost),
    } : null,
  };

  const history = Array.isArray(data.history)
    ? (data.history as unknown[]).map((point) => {
      const p = point && typeof point === 'object' ? point as Record<string, unknown> : {};
      return {
        date: toStringValue(p.date) ?? '',
        label: toStringValue(p.label) ?? '',
        requests: toNumber(p.requests),
        tokens: toNumber(p.tokens),
        cost: toNumber(p.cost),
        actualCost: toNumber(p.actual_cost),
        userCost: toNumber(p.user_cost),
      } satisfies AccountHistoryPoint;
    })
    : [];

  const models = Array.isArray(data.models)
    ? (data.models as unknown[]).map((item) => {
      const m = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      return {
        model: toStringValue(m.model) ?? '未知模型',
        requests: toNumber(m.requests),
        inputTokens: toNumber(m.input_tokens),
        outputTokens: toNumber(m.output_tokens),
        cacheCreationTokens: toNumber(m.cache_creation_tokens),
        cacheReadTokens: toNumber(m.cache_read_tokens),
        totalTokens: toNumber(m.total_tokens),
        cost: toNumber(m.cost),
        actualCost: toNumber(m.actual_cost),
      } satisfies AccountModelStat;
    })
    : [];

  return { summary, history, models };
}

/** 解析 /admin/accounts/:id/usage 原始响应（Codex 5h/7d 窗口） */
function parseUsageWindows(raw: unknown): AccountUsageWindows | null {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  if (Object.keys(data).length === 0) return null;
  const parseWindow = (value: unknown): UsageWindow | null => {
    if (!value || typeof value !== 'object') return null;
    const w = value as Record<string, unknown>;
    const statsRaw = w.window_stats && typeof w.window_stats === 'object'
      ? w.window_stats as Record<string, unknown>
      : null;
    return {
      utilization: toNumber(w.utilization),
      resetsAt: toStringValue(w.resets_at),
      remainingSeconds: toNumber(w.remaining_seconds),
      windowStats: statsRaw ? {
        requests: toNumber(statsRaw.requests),
        tokens: toNumber(statsRaw.tokens),
        cost: toNumber(statsRaw.cost),
        standardCost: toNumber(statsRaw.standard_cost),
        userCost: toNumber(statsRaw.user_cost),
      } : null,
    };
  };
  return {
    updatedAt: toStringValue(data.updated_at),
    fiveHour: parseWindow(data.five_hour),
    sevenDay: parseWindow(data.seven_day),
  };
}

function parseKeyBatchStats(raw: unknown): Map<number, { todayActualCost: number; totalActualCost: number }> {
  const result = new Map<number, { todayActualCost: number; totalActualCost: number }>();
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const stats = data.stats && typeof data.stats === 'object' ? data.stats as Record<string, unknown> : {};
  for (const [key, value] of Object.entries(stats)) {
    const id = Number(key);
    const stat = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    if (!Number.isInteger(id)) continue;
    result.set(id, {
      todayActualCost: toNumber(stat.today_actual_cost),
      totalActualCost: toNumber(stat.total_actual_cost),
    });
  }
  return result;
}

function parseKeyTrend(raw: unknown): KeyUsageTrendPoint[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const trend = Array.isArray(data.trend) ? data.trend : [];
  return trend.map((point) => {
    const p = point && typeof point === 'object' ? point as Record<string, unknown> : {};
    return {
      date: toStringValue(p.date) ?? '',
      apiKeyId: toNumber(p.api_key_id),
      requests: toNumber(p.requests),
      tokens: toNumber(p.tokens),
    } satisfies KeyUsageTrendPoint;
  });
}

/** 拉取单个账号的完整面板数据 */
async function fetchAccountDashboard(
  baseUrl: string,
  apiKey: string,
  id: number,
  label: string,
  energyType: VehicleEnergyType,
): Promise<AccountDashboard> {
  const [statsRaw, usageRaw] = await Promise.all([
    requestJson(baseUrl, apiKey, `/admin/accounts/${id}/stats?days=30`),
    requestJson(baseUrl, apiKey, `/admin/accounts/${id}/usage`),
  ]);
  const { summary, history, models } = parseAccountStats(statsRaw);
  return {
    id,
    label,
    energyType,
    summary,
    history,
    models,
    windows: parseUsageWindows(usageRaw),
  };
}

/** 拉取配置中所有账号（每个账号独立容错） */
async function fetchAccounts(
  baseUrl: string,
  apiKey: string,
  accounts: AiUsageConfig['accounts'],
  accountMetadata: Map<number, AiUsageAccountMeta>,
  sharePools: AiUsageSharePool[],
): Promise<AiUsageAccountSnapshot[]> {
  const results = await Promise.allSettled(accounts.map((account) => (
    fetchAccountDashboard(
      baseUrl,
      apiKey,
      account.id,
      accountMetadata.get(account.id)?.name ?? `账号 #${account.id}`,
      account.energyType,
    )
  )));
  return results.map((result, index) => {
    const share = resolveSharePool(accounts[index].poolId, sharePools);
    const isDisabled = accountMetadata.get(accounts[index].id)?.isDisabled;
    if (result.status === 'fulfilled') {
      return { ok: true, data: result.value, error: null, poolId: share.poolId, poolName: share.poolName, isDisabled };
    }
    const message = result.reason instanceof Error ? result.reason.message : '账号数据拉取失败';
    return { ok: false, data: null, error: message, poolId: share.poolId, poolName: share.poolName, isDisabled };
  });
}

/** 拉取全量账号元信息（id → name → 参与分组） */
export async function fetchAccountMeta(baseUrl: string, apiKey: string): Promise<{
  accounts: AiUsageAccountMeta[];
  groupNames: Map<number, string>;
  error: string | null;
}> {
  try {
    const raw = await requestJson(baseUrl, apiKey, '/admin/accounts?page=1&page_size=100');
    const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const items = Array.isArray(data.items) ? data.items : [];
    const accounts: AiUsageAccountMeta[] = [];
    const groupNames = new Map<number, string>();
    for (const item of items) {
      const entry = item && typeof item === 'object' ? item as Record<string, unknown> : {};
      const groups = Array.isArray(entry.account_groups) ? entry.account_groups : [];
      const groupIds: number[] = [];
      for (const group of groups) {
        const g = group && typeof group === 'object' ? group as Record<string, unknown> : {};
        const groupId = toNumber(g.group_id);
        if (!Number.isInteger(groupId) || groupId <= 0) continue;
        groupIds.push(groupId);
        const groupDetail = g.group && typeof g.group === 'object' ? g.group as Record<string, unknown> : {};
        const groupName = toStringValue(groupDetail.name);
        if (groupName) groupNames.set(groupId, groupName);
      }
      const id = toNumber(entry.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      accounts.push({
        id,
        name: toStringValue(entry.name) ?? `账号 #${id}`,
        isDisabled: entry.status === 'inactive' || entry.status === 'disabled' || entry.schedulable === false,
        groupIds: [...new Set(groupIds)],
      });
    }
    return { accounts, groupNames, error: null };
  } catch (error) {
    return {
      accounts: [],
      groupNames: new Map(),
      error: error instanceof Error ? error.message : '账号分组元数据拉取失败',
    };
  }
}

export interface KeyDiscoverySourceGroup {
  groupId: number;
  groupName: string;
  accountIds: number[];
  ok: boolean;
  keys: Array<{ id: number; label: string; status: string }>;
  error: string | null;
}

export interface ConfiguredKeyGroupTarget {
  groupId: number;
  groupName: string;
  accountIds: number[];
}

/** 将每辆车配置的分组名精确解析为 sub2api 分组，不回退到账号的其他分组。 */
export function resolveConfiguredKeyGroups(
  configuredAccounts: AiUsageConfig['accounts'],
  accountMeta: AiUsageAccountMeta[],
  groupNames: Map<number, string>,
): { targets: ConfiguredKeyGroupTarget[]; errors: string[] } {
  const targets = new Map<number, ConfiguredKeyGroupTarget>();
  const errors: string[] = [];
  const accountMetaById = new Map(accountMeta.map((account) => [account.id, account]));
  for (const configured of configuredAccounts) {
    const meta = accountMetaById.get(configured.id);
    if (!meta) {
      errors.push(`账号 #${configured.id} 缺少分组元数据`);
      continue;
    }
    const groupId = meta.groupIds.find((id) => groupNames.get(id) === configured.groupName);
    if (groupId === undefined) {
      errors.push(`账号 #${configured.id} 未加入配置分组「${configured.groupName}」`);
      continue;
    }
    const current = targets.get(groupId);
    if (current) {
      current.accountIds = [...new Set([...current.accountIds, configured.id])];
    } else {
      targets.set(groupId, {
        groupId,
        groupName: configured.groupName,
        accountIds: [configured.id],
      });
    }
  }
  return { targets: [...targets.values()], errors };
}

/** 合并分组发现结果；Key 跨页或跨分组重复时只保留一份。 */
export function mergeKeyDiscoveryGroups(
  sourceGroups: KeyDiscoverySourceGroup[],
  metadataError: string | null = null,
): { keys: DiscoveredKeyRef[]; discovery: KeyDiscoveryStatus } {
  const seen = new Set<number>();
  const keys: DiscoveredKeyRef[] = [];
  const groups = sourceGroups.map((group) => {
    let keyCount = 0;
    for (const key of group.keys) {
      if (!Number.isSafeInteger(key.id) || key.id <= 0 || seen.has(key.id)) continue;
      seen.add(key.id);
      keyCount += 1;
      keys.push({
        id: key.id,
        label: key.label || `Key #${key.id}`,
        status: key.status || 'unknown',
        groupId: group.groupId,
        groupName: group.groupName,
        accountIds: [...new Set(group.accountIds)].sort((left, right) => left - right),
      });
    }
    return {
      groupId: group.groupId,
      groupName: group.groupName,
      accountIds: [...new Set(group.accountIds)].sort((left, right) => left - right),
      ok: group.ok,
      keyCount,
      error: group.error,
    };
  });
  const failedCount = groups.filter((group) => !group.ok).length;
  const error = metadataError ?? (failedCount > 0 ? `${failedCount} 个分组的 Key 同步失败` : null);
  return {
    keys,
    discovery: {
      status: error ? 'degraded' : keys.length === 0 ? 'empty' : 'ok',
      totalKeys: keys.length,
      groups,
      error,
    },
  };
}

async function fetchGroupKeys(
  baseUrl: string,
  apiKey: string,
  groupId: number,
  groupName: string,
  accountIds: number[],
): Promise<KeyDiscoverySourceGroup> {
  const keys: KeyDiscoverySourceGroup['keys'] = [];
  try {
    for (let page = 1; page <= 100; page += 1) {
      const raw = await requestJson(
        baseUrl,
        apiKey,
        `/admin/groups/${groupId}/api-keys?page=${page}&page_size=${GROUP_KEY_PAGE_SIZE}`,
      );
      const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      const items = Array.isArray(data.items) ? data.items : [];
      for (const item of items) {
        const entry = item && typeof item === 'object' ? item as Record<string, unknown> : {};
        const id = toNumber(entry.id);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        keys.push({
          id,
          label: toStringValue(entry.name) ?? `Key #${id}`,
          status: toStringValue(entry.status) ?? 'unknown',
        });
      }
      const total = toNumber(data.total);
      if (items.length < GROUP_KEY_PAGE_SIZE || (total > 0 && keys.length >= total)) break;
    }
    return { groupId, groupName, accountIds, ok: true, keys, error: null };
  } catch (error) {
    return {
      groupId,
      groupName,
      accountIds,
      ok: false,
      keys: [],
      error: error instanceof Error ? error.message : '分组 Key 拉取失败',
    };
  }
}

/** 根据账号参与的 sub2api 分组自动发现 Key。 */
export async function discoverKeys(
  baseUrl: string,
  apiKey: string,
  configuredAccounts: AiUsageConfig['accounts'],
  accountMeta: AiUsageAccountMeta[],
  groupNames: Map<number, string>,
  metadataError: string | null,
): Promise<{ keys: DiscoveredKeyRef[]; discovery: KeyDiscoveryStatus }> {
  const resolved = resolveConfiguredKeyGroups(configuredAccounts, accountMeta, groupNames);
  const results = await Promise.all(resolved.targets.map((target) => fetchGroupKeys(
    baseUrl,
    apiKey,
    target.groupId,
    target.groupName,
    target.accountIds,
  )));
  const resolutionError = resolved.errors.length > 0 ? resolved.errors.join('；') : null;
  return mergeKeyDiscoveryGroups(results, metadataError ?? resolutionError);
}

/** 拉取自动发现 Key 的用量（批量今日/累计 + 每日趋势）。 */
async function fetchKeys(
  baseUrl: string,
  apiKey: string,
  keys: DiscoveredKeyRef[],
): Promise<Array<AiUsageSourceResult<KeyDashboard>>> {
  if (keys.length === 0) return [];
  const ids = keys.map((key) => key.id);
  try {
    const [batchRaw, trendRaw] = await Promise.all([
      requestJson(baseUrl, apiKey, '/admin/dashboard/api-keys-usage', {
        method: 'POST',
        body: JSON.stringify({ api_key_ids: ids }),
      }),
      requestJson(baseUrl, apiKey, '/admin/dashboard/api-keys-trend?granularity=day&limit=100'),
    ]);
    const batch = parseKeyBatchStats(batchRaw);
    const allTrend = parseKeyTrend(trendRaw);
    return keys.map((key) => {
      const stat = batch.get(key.id) ?? { todayActualCost: 0, totalActualCost: 0 };
      const trend = allTrend
        .filter((point) => point.apiKeyId === key.id)
        .map((point) => ({ date: point.date, requests: point.requests, tokens: point.tokens }));
      const accountId = key.accountIds.length === 1 ? key.accountIds[0] : undefined;
      return {
        ok: true,
        data: {
          id: key.id,
          label: key.label,
          status: key.status,
          accountId,
          accountSource: accountId !== undefined ? 'group' : undefined,
          groupId: key.groupId,
          groupName: key.groupName,
          groupCandidates: key.accountIds.length > 1 ? key.accountIds : undefined,
          todayActualCost: stat.todayActualCost,
          totalActualCost: stat.totalActualCost,
          trend,
        },
        error: null,
      };
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Key 用量拉取失败';
    return keys.map(() => ({
      ok: false,
      data: null,
      error: message,
    }));
  }
}

export interface AiUsageDashboardOptions {
  accountId?: number;
}

/** 聚合所有监控数据；accountId 存在时只加载指定监控账号。 */
export async function getAiUsageDashboard(options: AiUsageDashboardOptions = {}): Promise<AiUsageDashboard> {
  const config = await getAiUsageConfig();
  const scopedConfigAccounts = selectAiUsageAccounts(config.accounts, options.accountId);
  const baseUrl = config.baseUrl || DEFAULT_SUB2API_BASE_URL;
  if (!config.apiKey && !isDemoHome()) {
    throw new Error('未配置 sub2api 管理 API Key，请先在大盘配置中填写');
  }
  const [accountMetaResult, ops, openaiStatus] = await Promise.all([
    fetchAccountMeta(baseUrl, config.apiKey),
    fetchOpsDashboard(baseUrl, config.apiKey),
    getOpenAiStatus(),
  ]);
  const allAccountMeta = accountMetaResult.accounts;
  const groupNames = accountMetaResult.groupNames;
  const discoveryResult = await discoverKeys(
    baseUrl,
    config.apiKey,
    scopedConfigAccounts,
    allAccountMeta,
    groupNames,
    accountMetaResult.error,
  );
  const now = new Date();
  const today = formatDateInTimeZone(now);
  const weekStart = formatDateInTimeZone(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000));
  const [accounts, keys, weeklyRanking] = await Promise.all([
    fetchAccounts(
      baseUrl,
      config.apiKey,
      scopedConfigAccounts,
      new Map(allAccountMeta.map((account) => [account.id, account])),
      config.sharePools,
    ),
    fetchKeys(baseUrl, config.apiKey, discoveryResult.keys),
    fetchWeeklyKeyRanking(baseUrl, config.apiKey, discoveryResult.keys, weekStart, today),
  ]);
  const rankings: AiUsageRankings = {
    daily: buildDailyKeyRanking(keys, today),
    weekly: weeklyRanking,
  };
  return {
    baseUrl,
    accounts,
    keys,
    ops,
    rankings,
    openaiStatus,
    keyDiscovery: discoveryResult.discovery,
    updatedAt: Date.now(),
  };
}

/**
 * AI Usage 公开 DTO（sanitized 安全默认）： * 永远排除管理 API Key、Base URL、masked config、canEdit、未监控账号/密钥与配置选择元数据；
 * 只暴露已监控对象的真实名称、ID、分组与原始错误。
 */
export interface PublicAiUsageDashboard {
  openaiStatus: OpenAiStatus;
  accounts: AiUsageAccountSnapshot[];
  keys: Array<AiUsageSourceResult<KeyDashboard>>;
  ops: AiUsageSourceResult<OpsDashboard>;
  rankings: AiUsageRankings;
  keyDiscovery: KeyDiscoveryStatus;
  updatedAt: number;
}

/** sub2api 连接测试：校验管理 API Key 与账号/Key 元数据可读取。 */
export async function testAiUsageConnection(): Promise<{ ok: boolean; message: string }> {
  try {
    const config = await getAiUsageConfig();
    if (!config.apiKey) return { ok: false, message: '未配置管理 API Key' };
    const baseUrl = config.baseUrl || DEFAULT_SUB2API_BASE_URL;
    const accountMeta = await fetchAccountMeta(baseUrl, config.apiKey);
    if (accountMeta.error) return { ok: false, message: accountMeta.error };
    const discovery = await discoverKeys(
      baseUrl,
      config.apiKey,
      config.accounts,
      accountMeta.accounts,
      accountMeta.groupNames,
      null,
    );
    return {
      ok: discovery.discovery.status !== 'degraded',
      message: discovery.discovery.status === 'degraded'
        ? discovery.discovery.error ?? 'Key 自动发现失败'
        : `连接成功：自动发现 ${discovery.keys.length} 个 Key，${accountMeta.accounts.length} 个账号`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '连接失败' };
  }
}

export async function getPublicAiUsageDashboard(options: AiUsageDashboardOptions = {}): Promise<PublicAiUsageDashboard> {
  const dashboard = await getAiUsageDashboard(options);
  return {
    accounts: dashboard.accounts,
    keys: dashboard.keys,
    ops: dashboard.ops,
    rankings: dashboard.rankings,
    openaiStatus: dashboard.openaiStatus,
    keyDiscovery: dashboard.keyDiscovery,
    updatedAt: dashboard.updatedAt,
  };
}
