import {
  computeAiUsageSourceId,
  DEFAULT_SUB2API_BASE_URL,
  getAiUsageConfig,
} from '@/app/server/ai-usage-config.server';
import { discoverKeys, fetchAccountMeta, requestJson } from '@/app/server/ai-usage.server';
import { getRepositories } from '@/app/server/repositories';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import type { JsonObject, JsonValue } from '@/app/server/repositories/types';

/**
 * AI 用量历史落库任务。
 *
 * sub2api 的明细保留期有限（按 Key 约 90 天、全平台约 190 天），因此把页面用到的
 * 全部历史口径落到本地库，长期累积成全量历史，读取层不再依赖上游保留窗口：
 * - 按 Key 天/小时：3D 图与 Key 趋势、周排行（trend?api_key_id=...）；
 * - 全平台天：全部汇总的按天趋势（trend 无 Key 过滤）；
 * - 全平台模型天：模型分布（dashboard/models，只能按天逐日补齐）；
 * - 监控账号天：账号卡片 30 天历史（accounts/:id/stats，上游 days 上限 90）。
 *
 * 约定：
 * - 只写「已完结」的桶（day < 今天、hour < 当前小时），T+1 只增不回改，避免固化半天中间值；
 * - 数据库按数据源隔离（sourceId = baseUrl 归一化后的 sha256）；
 * - 每天 Asia/Shanghai 01:10 固化前一天数据（此时前一天已完整），进程重启超过 20 小时
 *   未采集时先补一轮；长时间未采集会自动按全量窗口重扫；
 * - 天/账号维度每轮回读整段窗口（成本低、可自愈缺口），小时维度默认只回读最近 7 天，
 *   首次运行或 `--full` 时回填整段可回填窗口；
 * - 实时口径不在这里：页面/接口触发时按需查询并复用 10 分钟
 *   （见 ai-usage-live-cache.server.ts）。
 */

const TIME_ZONE = 'Asia/Shanghai';
/** 按 Key 天明细：上游保留约 90 天，回读 120 天以覆盖可回填窗口。 */
const KEY_DAILY_WINDOW_DAYS = 120;
/** 按 Key 小时明细：首次/全量回填的回读窗口（上游保留约 90 天，只保留展示需要的 30 天）。 */
const KEY_HOURLY_FULL_WINDOW_DAYS = 30;
/**
 * 按 Key 小时明细的增量回读窗口：每日一轮，覆盖跨天、偶发漏跑与重启窗口。
 * 超过该窗口未采集时自动按全量窗口重扫（见 FULL_BACKFILL_AFTER_MS）。
 */
const KEY_HOURLY_RECENT_WINDOW_DAYS = 7;
/** 全平台天趋势：上游保留约 190 天。 */
const PLATFORM_DAILY_WINDOW_DAYS = 200;
/** 模型分布按天回填窗口（上游保留约 90 天）。 */
const MODEL_BACKFILL_WINDOW_DAYS = 90;
/** 账号历史窗口：上游 `days` 参数最大 90（更大的值会回退到 30）。 */
const ACCOUNT_WINDOW_DAYS = 90;
/** 增量回读并发（每个上游请求独立，避免打爆数据源）。 */
const CONCURRENCY = 4;
/** 每日定时固化前一天数据：Asia/Shanghai 01:10（此时前一天的天/小时桶均已完结）。 */
const DAILY_RUN_HOUR = 1;
const DAILY_RUN_MINUTE = 10;
/** 启动补跑阈值：距上次成功运行超过该时长（或从未运行）才先补一轮。 */
const STALE_RUN_MS = 20 * 60 * 60_000;
/** 超过该时长未采集时按全量窗口重扫，避免小时窗口出现永久缺口。 */
const FULL_BACKFILL_AFTER_MS = 6 * 24 * 60 * 60_000;
/** 启动后延迟首次检查，避开启动高峰。 */
const INITIAL_DELAY_MS = 2 * 60_000;
/** 快照状态（记录每个数据源是否完成首次全量回填与上次成功时间）。 */
const STATE_KEY = 'ai-usage-snapshot-state';

function formatDateInTimeZone(date: Date, timeZone = TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
}

/** 当前小时桶（`YYYY-MM-DD HH:00`）；当前小时仍在累积，不写入。 */
function formatHourInTimeZone(date: Date, timeZone = TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const hour = String(Number(values.get('hour')) % 24).padStart(2, '0');
  return `${values.get('year')}-${values.get('month')}-${values.get('day')} ${hour}:00`;
}

function shiftDay(day: string, offsetDays: number): string {
  const base = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(base)) return day;
  return new Date(base + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toTokenCount(value: unknown): bigint {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? BigInt(Math.max(0, Math.round(parsed))) : BigInt(0);
}

export interface DailySnapshotPoint {
  day: string;
  requests: number;
  tokens: bigint;
  cost: number;
}

export interface HourlySnapshotPoint {
  bucket: string;
  requests: number;
  tokens: bigint;
  cost: number;
}

export interface ModelSnapshotPoint {
  model: string;
  requests: number;
  inputTokens: bigint;
  outputTokens: bigint;
  cacheCreationTokens: bigint;
  cacheReadTokens: bigint;
  totalTokens: bigint;
  cost: number;
  actualCost: number;
}

export interface AccountSnapshotPoint {
  day: string;
  requests: number;
  tokens: bigint;
  cost: number;
  actualCost: number;
  userCost: number;
}

/** 解析按天趋势响应，只保留 day < today 的完结数据。 */
export function parseCompletedDailyPoints(raw: unknown, today: string): DailySnapshotPoint[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const trend = Array.isArray(data.trend) ? data.trend as unknown[] : [];
  const points: DailySnapshotPoint[] = [];
  for (const item of trend) {
    const point = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const day = typeof point.date === 'string' ? point.date.slice(0, 10) : '';
    // 只写完结日：当天的数据仍在累积，T+1 才固化。
    if (!day || day >= today) continue;
    points.push({
      day,
      requests: toNumber(point.requests),
      tokens: toTokenCount(point.total_tokens),
      cost: toNumber(point.actual_cost ?? point.cost),
    });
  }
  return points;
}

/** 解析按小时趋势响应，只保留 bucket < currentHour 的完结数据。 */
export function parseCompletedHourlyPoints(raw: unknown, currentHour: string): HourlySnapshotPoint[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const trend = Array.isArray(data.trend) ? data.trend as unknown[] : [];
  const points: HourlySnapshotPoint[] = [];
  for (const item of trend) {
    const point = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const bucket = typeof point.date === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(point.date)
      ? point.date
      : '';
    if (!bucket || bucket >= currentHour) continue;
    points.push({
      bucket,
      requests: toNumber(point.requests),
      tokens: toTokenCount(point.total_tokens),
      cost: toNumber(point.actual_cost ?? point.cost),
    });
  }
  return points;
}

/** 解析 dashboard/models 响应（窗口内按模型的聚合）。 */
export function parseModelPoints(raw: unknown): ModelSnapshotPoint[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const models = Array.isArray(data.models) ? data.models as unknown[] : [];
  return models.flatMap((item) => {
    const model = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const name = typeof model.model === 'string' && model.model.trim() ? model.model.trim() : '';
    if (!name) return [];
    const cost = toNumber(model.actual_cost ?? model.cost);
    return [{
      model: name,
      requests: toNumber(model.requests),
      inputTokens: toTokenCount(model.input_tokens),
      outputTokens: toTokenCount(model.output_tokens),
      cacheCreationTokens: toTokenCount(model.cache_creation_tokens),
      cacheReadTokens: toTokenCount(model.cache_read_tokens),
      totalTokens: toTokenCount(model.total_tokens),
      cost: toNumber(model.cost),
      actualCost: cost,
    }];
  });
}

/** 解析账号历史响应，只保留 day < today 的完结数据。 */
export function parseCompletedAccountPoints(raw: unknown, today: string): AccountSnapshotPoint[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const history = Array.isArray(data.history) ? data.history as unknown[] : [];
  const points: AccountSnapshotPoint[] = [];
  for (const item of history) {
    const point = item && typeof item === 'object' ? item as Record<string, unknown> : {};
    const day = typeof point.date === 'string' ? point.date.slice(0, 10) : '';
    if (!day || day >= today) continue;
    points.push({
      day,
      requests: toNumber(point.requests),
      tokens: toTokenCount(point.tokens),
      cost: toNumber(point.cost),
      actualCost: toNumber(point.actual_cost),
      userCost: toNumber(point.user_cost),
    });
  }
  return points;
}

function trendPath(params: Record<string, string | number>): string {
  return `/admin/dashboard/trend?${new URLSearchParams({
    timezone: TIME_ZONE,
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
  }).toString()}`;
}

async function runWithConcurrency<T>(items: T[], worker: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(workers);
}

interface SnapshotRunCounts {
  keyDays: number;
  keyHours: number;
  platformDays: number;
  modelDays: number;
  accountDays: number;
  failures: string[];
}

/** 全平台天趋势（无 Key 过滤）。 */
async function collectPlatformDaily(
  baseUrl: string,
  apiKey: string,
  sourceId: string,
  today: string,
  counts: SnapshotRunCounts,
): Promise<void> {
  const startDay = shiftDay(today, -(PLATFORM_DAILY_WINDOW_DAYS - 1));
  const raw = await requestJson(baseUrl, apiKey, trendPath({
    start_date: startDay,
    end_date: today,
    granularity: 'day',
  }));
  const points = parseCompletedDailyPoints(raw, today);
  await getRepositories().aiUsage.upsertPlatformDailyStats(sourceId, points);
  counts.platformDays = points.length;
}

/** 按 Key 天 + 小时趋势。 */
async function collectKeyStats(
  baseUrl: string,
  apiKey: string,
  sourceId: string,
  keyIds: number[],
  today: string,
  currentHour: string,
  full: boolean,
  counts: SnapshotRunCounts,
): Promise<void> {
  const dayStart = shiftDay(today, -(KEY_DAILY_WINDOW_DAYS - 1));
  const hourStart = full
    ? shiftDay(today, -(KEY_HOURLY_FULL_WINDOW_DAYS - 1))
    : shiftDay(today, -(KEY_HOURLY_RECENT_WINDOW_DAYS - 1));

  const daily: Array<{ keyId: number; day: string; requests: number; tokens: bigint; cost: number }> = [];
  const hourly: Array<{ keyId: number; bucket: string; requests: number; tokens: bigint; cost: number }> = [];

  await runWithConcurrency(keyIds, async (keyId) => {
    try {
      const [dayRaw, hourRaw] = await Promise.all([
        requestJson(baseUrl, apiKey, trendPath({
          start_date: dayStart,
          end_date: today,
          granularity: 'day',
          api_key_id: keyId,
        })),
        requestJson(baseUrl, apiKey, trendPath({
          start_date: hourStart,
          end_date: today,
          granularity: 'hour',
          api_key_id: keyId,
        })),
      ]);
      for (const point of parseCompletedDailyPoints(dayRaw, today)) {
        daily.push({ keyId, ...point });
      }
      for (const point of parseCompletedHourlyPoints(hourRaw, currentHour)) {
        hourly.push({ keyId, ...point });
      }
    } catch (error) {
      counts.failures.push(`Key #${keyId} 趋势采集失败：${error instanceof Error ? error.message : '未知错误'}`);
    }
  });

  const repository = getRepositories().aiUsage;
  await repository.upsertDailyStats(sourceId, daily);
  await repository.upsertHourlyStats(sourceId, hourly);
  counts.keyDays = daily.length;
  counts.keyHours = hourly.length;
}

/**
 * 全平台模型分布按天补齐：上游只支持窗口聚合，因此对缺失的、当天有流量的日期逐日回读。
 * 空白天（trend 无点位）不会进入待补列表，避免每轮重复请求。
 */
async function collectModelDaily(
  baseUrl: string,
  apiKey: string,
  sourceId: string,
  today: string,
  counts: SnapshotRunCounts,
): Promise<void> {
  const repository = getRepositories().aiUsage;
  const since = shiftDay(today, -(MODEL_BACKFILL_WINDOW_DAYS - 1));
  const [platformRows, modelRows] = await Promise.all([
    repository.listPlatformDailyStatsSince(sourceId, since),
    repository.listModelDailyStatsSince(sourceId, since),
  ]);
  const activeDays = new Set(platformRows.filter((row) => row.requests > 0).map((row) => row.day));
  const coveredDays = new Set(modelRows.map((row) => row.day));
  const missing: string[] = [];
  for (let offset = 1; offset < MODEL_BACKFILL_WINDOW_DAYS; offset += 1) {
    const day = shiftDay(today, -offset);
    if (activeDays.has(day) && !coveredDays.has(day)) missing.push(day);
  }
  if (missing.length === 0) return;

  const collected: Array<{ day: string; point: ModelSnapshotPoint }> = [];
  await runWithConcurrency(missing, async (day) => {
    try {
      const raw = await requestJson(baseUrl, apiKey, `/admin/dashboard/models?${new URLSearchParams({
        start_date: day,
        end_date: day,
        timezone: TIME_ZONE,
      }).toString()}`);
      for (const point of parseModelPoints(raw)) collected.push({ day, point });
    } catch (error) {
      counts.failures.push(`模型分布 ${day} 采集失败：${error instanceof Error ? error.message : '未知错误'}`);
    }
  });

  await repository.upsertModelDailyStats(sourceId, collected.map(({ day, point }) => ({ day, ...point })));
  counts.modelDays = collected.length;
}

/** 监控账号天历史。 */
async function collectAccountStats(
  baseUrl: string,
  apiKey: string,
  sourceId: string,
  accountIds: number[],
  today: string,
  counts: SnapshotRunCounts,
): Promise<void> {
  const collected: Array<{ accountId: number } & AccountSnapshotPoint> = [];
  await runWithConcurrency(accountIds, async (accountId) => {
    try {
      const raw = await requestJson(baseUrl, apiKey, `/admin/accounts/${accountId}/stats?days=${ACCOUNT_WINDOW_DAYS}`);
      for (const point of parseCompletedAccountPoints(raw, today)) collected.push({ accountId, ...point });
    } catch (error) {
      counts.failures.push(`账号 #${accountId} 历史采集失败：${error instanceof Error ? error.message : '未知错误'}`);
    }
  });
  await getRepositories().aiUsage.upsertAccountDailyStats(sourceId, collected);
  counts.accountDays = collected.length;
}

interface SnapshotState {
  sources: Record<string, { fullBackfillAt: number; lastRunAt: number }>;
}

function parseSnapshotState(value: JsonValue | null): SnapshotState {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const sourcesRaw = raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources)
    ? raw.sources as Record<string, unknown>
    : {};
  const sources: SnapshotState['sources'] = {};
  for (const [sourceId, entry] of Object.entries(sourcesRaw)) {
    const record = entry && typeof entry === 'object' && !Array.isArray(entry)
      ? entry as Record<string, unknown>
      : {};
    sources[sourceId] = {
      fullBackfillAt: toNumber(record.fullBackfillAt),
      lastRunAt: toNumber(record.lastRunAt),
    };
  }
  return { sources };
}

export interface AiUsageSnapshotResult {
  sourceId: string;
  full: boolean;
  keys: number;
  platformDays: number;
  keyDays: number;
  keyHours: number;
  modelDays: number;
  accountDays: number;
  failures: string[];
}

/** 采集一轮：平台/Key/账号/模型四类历史，只写已完结的桶。 */
export async function runAiUsageSnapshotOnce(
  options: { full?: boolean; now?: Date } = {},
): Promise<AiUsageSnapshotResult> {
  const config = await getAiUsageConfig();
  if (!config.apiKey) throw new Error('未配置 sub2api 管理 API Key');
  const baseUrl = config.baseUrl || DEFAULT_SUB2API_BASE_URL;
  const sourceId = computeAiUsageSourceId(baseUrl);
  const repository = getRepositories().aiUsage;
  const state = parseSnapshotState(await getRepositories().appConfig.getJson(STATE_KEY));
  const entry = state.sources[sourceId];

  const now = options.now ?? new Date();
  // 从未跑过或长时间未采集时按全量回填，保证小时/天窗口不留缺口。
  const full = options.full === true || entry === undefined || now.getTime() - entry.lastRunAt > FULL_BACKFILL_AFTER_MS;

  const today = formatDateInTimeZone(now);
  const currentHour = formatHourInTimeZone(now);

  // 迁移前的天维度快照没有数据源标识，交给当前数据源认领，保证历史可见。
  await repository.claimLegacyDailyStats(sourceId).catch((error) => {
    console.error('[ai-usage] 认领历史快照失败:', error);
  });

  const accountMeta = await fetchAccountMeta(baseUrl, config.apiKey);
  const discovery = await discoverKeys(
    baseUrl,
    config.apiKey,
    config.accounts,
    accountMeta.accounts,
    accountMeta.groupNames,
    accountMeta.error,
  );
  const keyIds = discovery.keys.map((key) => key.id);
  const counts: SnapshotRunCounts = {
    keyDays: 0,
    keyHours: 0,
    platformDays: 0,
    modelDays: 0,
    accountDays: 0,
    failures: [],
  };

  await Promise.all([
    collectPlatformDaily(baseUrl, config.apiKey, sourceId, today, counts).catch((error) => {
      counts.failures.push(`全平台趋势采集失败：${error instanceof Error ? error.message : '未知错误'}`);
    }),
    collectKeyStats(baseUrl, config.apiKey, sourceId, keyIds, today, currentHour, full, counts).catch((error) => {
      counts.failures.push(`Key 趋势采集失败：${error instanceof Error ? error.message : '未知错误'}`);
    }),
    collectAccountStats(baseUrl, config.apiKey, sourceId, config.accounts.map((account) => account.id), today, counts).catch((error) => {
      counts.failures.push(`账号历史采集失败：${error instanceof Error ? error.message : '未知错误'}`);
    }),
  ]);
  // 模型补齐依赖平台天趋势的“有流量日期”，必须等平台采集完成后再判断缺口。
  await collectModelDaily(baseUrl, config.apiKey, sourceId, today, counts).catch((error) => {
    counts.failures.push(`模型分布采集失败：${error instanceof Error ? error.message : '未知错误'}`);
  });

  const nextState: JsonObject = {
    sources: {
      ...Object.fromEntries(Object.entries(state.sources).map(([id, entry]) => [id, { ...entry }])),
      [sourceId]: { fullBackfillAt: full ? Date.now() : state.sources[sourceId].fullBackfillAt, lastRunAt: Date.now() },
    },
  };
  await getRepositories().appConfig.upsertJson(STATE_KEY, nextState).catch((error) => {
    console.error('[ai-usage] 写入快照状态失败:', error);
  });

  return { sourceId, full, keys: keyIds.length, ...counts };
}

async function runGuarded(): Promise<void> {
  try {
    if (!(await isFeatureEnabled('aiUsage'))) return;
    const result = await runAiUsageSnapshotOnce();
    console.info(
      `[ai-usage] 历史快照完成（${result.full ? '全量回填' : '增量'}）：`
      + `${result.keys} 个 Key / 天 ${result.keyDays} 行 / 小时 ${result.keyHours} 行 / `
      + `平台 ${result.platformDays} 天 / 模型 ${result.modelDays} 行 / 账号 ${result.accountDays} 行`,
    );
    for (const failure of result.failures) console.warn(`[ai-usage] ${failure}`);
  } catch (error) {
    console.error('[ai-usage] 历史快照失败:', error);
  }
}

const globalForSnapshot = globalThis as typeof globalThis & {
  aiUsageSnapshotState?: {
    timer: ReturnType<typeof setTimeout> | null;
    inFlight: Promise<void> | null;
  };
};

/** 距下一个 Asia/Shanghai `hour:minute` 的毫秒数（中国无夏令时，固定 +08:00）。 */
export function msUntilShanghaiTime(hour: number, minute: number, now = Date.now()): number {
  const offsetMs = 8 * 60 * 60_000;
  const dayMs = 24 * 60 * 60_000;
  const shanghaiNow = now + offsetMs;
  const dayStart = Math.floor(shanghaiNow / dayMs) * dayMs;
  let target = dayStart + (hour * 60 + minute) * 60_000;
  if (target <= shanghaiNow) target += dayMs;
  return target - shanghaiNow;
}

/** 是否需要在启动后补跑一轮（未配置数据源时返回 false，不做无意义请求）。 */
async function needsStartupCatchUp(): Promise<boolean> {
  const config = await getAiUsageConfig();
  if (!config.apiKey) return false;
  const sourceId = computeAiUsageSourceId(config.baseUrl || DEFAULT_SUB2API_BASE_URL);
  const state = parseSnapshotState(await getRepositories().appConfig.getJson(STATE_KEY));
  const lastRunAt = state.sources[sourceId]?.lastRunAt ?? 0;
  return Date.now() - lastRunAt >= STALE_RUN_MS;
}

/**
 * 注册历史快照任务（由 instrumentation.ts 调用；重复调用不会叠加定时器）。
 * 每天 Asia/Shanghai 01:10 固化前一天数据；进程重启时若距上次成功运行超过 20 小时会先补一轮。
 */
export function ensureAiUsageSnapshotWorker(): void {
  const state = globalForSnapshot.aiUsageSnapshotState ??= { timer: null, inFlight: null };
  if (state.timer) return;

  const schedule = (delayMs: number) => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      void tick();
    }, delayMs);
    state.timer.unref?.();
  };

  const tick = async (): Promise<void> => {
    if (!state.inFlight) {
      state.inFlight = runGuarded().finally(() => {
        state.inFlight = null;
      });
    }
    await state.inFlight;
    schedule(msUntilShanghaiTime(DAILY_RUN_HOUR, DAILY_RUN_MINUTE));
  };

  state.timer = setTimeout(() => {
    state.timer = null;
    void (async () => {
      try {
        if (!(await needsStartupCatchUp())) {
          schedule(msUntilShanghaiTime(DAILY_RUN_HOUR, DAILY_RUN_MINUTE));
          return;
        }
      } catch (error) {
        console.error('[ai-usage] 读取快照状态失败，执行启动补跑:', error);
      }
      await tick();
    })();
  }, INITIAL_DELAY_MS);
  state.timer.unref?.();
}
