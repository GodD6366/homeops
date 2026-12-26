import { isDemoHome } from '@/app/server/smart-home/private-site';
import {
  computeAiUsageSourceId,
  getAiUsageConfig,
  DEFAULT_SUB2API_BASE_URL,
} from '@/app/server/ai-usage-config.server';
import { selectAiUsageAccounts } from '@/app/server/ai-usage-query.server';
import { getRepositories } from '@/app/server/repositories';
import { withAiUsageLiveCache } from '@/app/server/ai-usage-live-cache.server';
import { discoverKeys, fetchAccountMeta } from '@/app/server/ai-usage.server';

/**
 * AI 用量分析（usage analysis）数据源。
 *
 * 历史优先走本地快照（见 ai-usage-snapshot.server.ts），上游只用于补齐尚未落库的
 * 最近数据（通常只有今天），因此不再受 sub2api 明细保留期限制：
 * - 全平台按天：本地全平台快照 + 实时最近两天；
 * - 全平台模型：本地模型天快照 + 实时当天模型分布；
 * - 每个监控 Key：本地天/小时快照 + 实时最近两天。
 * 快照覆盖的桶以快照为准（已完结、不再回改）。
 */

const REQUEST_TIMEOUT_MS = 20_000;
const ANALYSIS_CONCURRENCY = 4;
const HOURLY_WINDOW_DAYS = 7;
/**
 * 天维度展示窗口：24 周 × 7 天 = 168 格。
 * 本地快照全量累积历史，窗口按已有数据自适应增长，上限 168 天。
 */
const DAILY_WINDOW_DAYS = 168;
/** 实时补齐窗口：只向 sub2api 取最近几天，历史由本地快照提供。 */
const LIVE_WINDOW_DAYS = 2;
/** 读取快照的天数上限，避免快照异常膨胀时拉爆内存。 */
const DAILY_SNAPSHOT_MAX_DAYS = 2000;
const TIME_ZONE = 'Asia/Shanghai';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AnalysisTrendPoint {
  /** 小时点格式 `YYYY-MM-DD HH:mm`，天点格式 `YYYY-MM-DD` */
  date: string;
  requests: number;
  tokens: number;
  cost: number;
}

export interface AnalysisModelStat {
  model: string;
  requests: number;
  tokens: number;
  cost: number;
}

export interface AnalysisKeySeries {
  keyId: number;
  label: string;
  /** 最终归属账号（与大盘 Key 面板同口径） */
  accountId?: number;
  groupId?: number;
  /** 近 7 天小时粒度 */
  hourly: AnalysisTrendPoint[];
  /** 近 49 天（7 周）天粒度 */
  daily: AnalysisTrendPoint[];
}

export interface AiUsageAnalysis {
  startDate: string;
  endDate: string;
  /** 小时维度窗口起始日（格子列 = 小时、行 = 天） */
  hourlyStartDate: string;
  hourlyWindowDays: number;
  /** 天维度窗口天数（7 周 = 49 天，一格 = 一天） */
  dailyWindowDays: number;
  aggregate: {
    daily: AnalysisTrendPoint[];
    models: AnalysisModelStat[];
  };
  keys: AnalysisKeySeries[];
  /** 单个 Key 拉取失败的说明（面板降级提示） */
  failures: string[];
  updatedAt: number;
}

export interface AiUsageAnalysisResult {
  ok: boolean;
  data: AiUsageAnalysis | null;
  error: string | null;
}

interface TrendRawPoint {
  date?: unknown;
  requests?: unknown;
  total_tokens?: unknown;
  cost?: unknown;
  actual_cost?: unknown;
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toStringValue(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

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

/** 解析 /admin/dashboard/trend 的点位（小时/天共用）。 */
export function parseTrend(raw: unknown): AnalysisTrendPoint[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const trend = Array.isArray(data.trend) ? data.trend as unknown[] : [];
  return trend.map((item) => {
    const point = (item && typeof item === 'object' ? item : {}) as TrendRawPoint;
    return {
      date: toStringValue(point.date) ?? '',
      requests: toNumber(point.requests),
      tokens: toNumber(point.total_tokens),
      cost: toNumber(point.actual_cost ?? point.cost),
    };
  });
}

/** 把多条趋势按时间点求和（单车视图的“全部汇总”）。 */
export function mergeTrend(seriesList: AnalysisTrendPoint[][]): AnalysisTrendPoint[] {
  const merged = new Map<string, AnalysisTrendPoint>();
  for (const series of seriesList) {
    for (const point of series) {
      if (!point.date) continue;
      const current = merged.get(point.date);
      if (current) {
        current.requests += point.requests;
        current.tokens += point.tokens;
        current.cost += point.cost;
      } else {
        merged.set(point.date, { ...point });
      }
    }
  }
  return [...merged.values()].sort((left, right) => left.date.localeCompare(right.date));
}

/**
 * 合并本地快照与实时明细：快照覆盖的桶以快照为准（已完结、稳定），
 * 其余桶用实时数据补足（通常是今天与快照尚未覆盖的最近几天）。
 */
export function mergeDailySeries(
  cached: Array<{ day: string; requests: number; tokens: number | bigint; cost: number }>,
  live: AnalysisTrendPoint[],
): AnalysisTrendPoint[] {
  const merged = new Map<string, AnalysisTrendPoint>();
  for (const point of live) {
    const day = point.date.slice(0, 10);
    if (!day) continue;
    merged.set(day, { ...point, date: day });
  }
  for (const row of cached) {
    merged.set(row.day, { date: row.day, requests: row.requests, tokens: Number(row.tokens), cost: row.cost });
  }
  return [...merged.values()].sort((left, right) => left.date.localeCompare(right.date));
}

/** 小时维度合并：桶格式为 `YYYY-MM-DD HH:00`，规则与天维度一致。 */
export function mergeHourlySeries(
  cached: Array<{ bucket: string; requests: number; tokens: number | bigint; cost: number }>,
  live: AnalysisTrendPoint[],
): AnalysisTrendPoint[] {
  const merged = new Map<string, AnalysisTrendPoint>();
  for (const point of live) {
    if (!point.date) continue;
    merged.set(point.date, { ...point });
  }
  for (const row of cached) {
    merged.set(row.bucket, { date: row.bucket, requests: row.requests, tokens: Number(row.tokens), cost: row.cost });
  }
  return [...merged.values()].sort((left, right) => left.date.localeCompare(right.date));
}

/** 模型分布合并：本地按天快照 + 实时当天分布，按模型汇总。 */
export function mergeModelStats(
  cached: Array<{ model: string; requests: number; totalTokens: number | bigint; cost: number }>,
  live: AnalysisModelStat[],
): AnalysisModelStat[] {
  const merged = new Map<string, AnalysisModelStat>();
  for (const row of cached) {
    const current = merged.get(row.model) ?? { model: row.model, requests: 0, tokens: 0, cost: 0 };
    current.requests += row.requests;
    current.tokens += Number(row.totalTokens);
    current.cost += row.cost;
    merged.set(row.model, current);
  }
  for (const row of live) {
    const current = merged.get(row.model) ?? { model: row.model, requests: 0, tokens: 0, cost: 0 };
    current.requests += row.requests;
    current.tokens += row.tokens;
    current.cost += row.cost;
    merged.set(row.model, current);
  }
  return [...merged.values()].sort((left, right) => right.tokens - left.tokens);
}

/** 解析 /admin/dashboard/models 的模型分布。 */
export function parseModels(raw: unknown): AnalysisModelStat[] {
  const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const models = Array.isArray(data.models) ? data.models as unknown[] : [];
  return models
    .map((item) => {
      const model = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
      return {
        model: toStringValue(model.model) ?? '未知模型',
        requests: toNumber(model.requests),
        tokens: toNumber(model.total_tokens),
        cost: toNumber(model.actual_cost ?? model.cost),
      };
    })
    .sort((left, right) => right.tokens - left.tokens);
}

async function requestJson(
  baseUrl: string,
  apiKey: string,
  path: string,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  if (isDemoHome()) return {};
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { 'x-api-key': apiKey },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`sub2api ${path} 请求失败（HTTP ${response.status}）`);
  }
  const body = await response.json() as { code?: number | string; message?: string; data?: unknown };
  if (body.code !== 0) {
    throw new Error(`sub2api ${path} 返回错误：${body.message || '未知错误'}`);
  }
  return body.data;
}

function buildTrendPath(params: Record<string, string | number>): string {
  const query = new URLSearchParams({
    timezone: TIME_ZONE,
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
  });
  return `/admin/dashboard/trend?${query.toString()}`;
}

/** 有限并发地拉取每个监控 Key 的小时 + 天趋势（窗口按 Key 分别指定，用于快照缺失回退）。 */
async function fetchKeySeries(
  baseUrl: string,
  apiKey: string,
  keys: Array<{ id: number; label: string; accountId?: number; groupId?: number; hourlyStart: string; dailyStart: string }>,
  endDate: string,
): Promise<{ series: AnalysisKeySeries[]; failures: string[] }> {
  const series: AnalysisKeySeries[] = [];
  const failures: string[] = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(ANALYSIS_CONCURRENCY, keys.length) }, async () => {
    while (cursor < keys.length) {
      const key = keys[cursor];
      cursor += 1;
      try {
        const [hourlyRaw, dailyRaw] = await Promise.all([
          requestJson(baseUrl, apiKey, buildTrendPath({
            start_date: key.hourlyStart,
            end_date: endDate,
            granularity: 'hour',
            api_key_id: key.id,
          }), REQUEST_TIMEOUT_MS),
          requestJson(baseUrl, apiKey, buildTrendPath({
            start_date: key.dailyStart,
            end_date: endDate,
            granularity: 'day',
            api_key_id: key.id,
          }), REQUEST_TIMEOUT_MS),
        ]);
        series.push({
          keyId: key.id,
          label: key.label,
          accountId: key.accountId,
          groupId: key.groupId,
          hourly: parseTrend(hourlyRaw),
          daily: parseTrend(dailyRaw),
        });
      } catch (error) {
        failures.push(`#${key.id} ${key.label}：${error instanceof Error ? error.message : '趋势拉取失败'}`);
      }
    }
  });
  await Promise.all(workers);
  series.sort((left, right) => left.keyId - right.keyId);
  return { series, failures };
}

/**
 * 拉取用量分析数据（全部汇总 + 每个监控 Key 的个人趋势）。
 * 结果在进程内缓存 5 分钟；并发请求合并为同一次上游拉取。
 */
export async function getAiUsageAnalysis(options: { accountId?: number } = {}): Promise<AiUsageAnalysisResult> {
  const config = await getAiUsageConfig();
  const baseUrl = config.baseUrl || DEFAULT_SUB2API_BASE_URL;
  // 实时口径按需查询：全部汇总与单车视图各自缓存 10 分钟（见 ai-usage-live-cache.server.ts）。
  const cacheKey = `analysis:${options.accountId ?? 'all'}:${computeAiUsageSourceId(baseUrl)}`;
  try {
    return await withAiUsageLiveCache(cacheKey, async (): Promise<AiUsageAnalysisResult> => {
      if (!config.apiKey && !isDemoHome()) {
        throw new Error('未配置 sub2api 管理 API Key，请先在大盘配置中填写');
      }
      const now = new Date();
      const endDate = formatDateInTimeZone(now);
      const hourlyStart = formatDateInTimeZone(new Date(now.getTime() - (HOURLY_WINDOW_DAYS - 1) * 24 * 60 * 60 * 1000));
      const dailyStart = formatDateInTimeZone(new Date(now.getTime() - (DAILY_WINDOW_DAYS - 1) * 24 * 60 * 60 * 1000));

      // Key 清单与大盘 Key 面板同源：配置账号 → 分组 → Key。
      const accountMeta = await fetchAccountMeta(baseUrl, config.apiKey);
      const scopedAccounts = selectAiUsageAccounts(config.accounts, options.accountId);
      const discovery = await discoverKeys(
        baseUrl,
        config.apiKey,
        scopedAccounts,
        accountMeta.accounts,
        accountMeta.groupNames,
        accountMeta.error,
      );
      const keyRefs = discovery.keys.map((key) => ({
        id: key.id,
        label: key.label,
        accountId: key.accountIds.length === 1 ? key.accountIds[0] : undefined,
        groupId: key.groupId,
      }));

      // 本地历史快照：覆盖 sub2api 已丢弃的历史（按 Key 约 90 天、全平台约 190 天）。
      const snapshotSince = formatDateInTimeZone(
        new Date(now.getTime() - (DAILY_SNAPSHOT_MAX_DAYS - 1) * DAY_MS),
      );
      const liveSince = formatDateInTimeZone(new Date(now.getTime() - (LIVE_WINDOW_DAYS - 1) * DAY_MS));
      const sourceId = computeAiUsageSourceId(baseUrl);
      const repository = getRepositories().aiUsage;

      const [snapshotDaily, snapshotHourly, platformRows, modelRows] = await Promise.all([
        repository.listDailyStatsSince(sourceId, snapshotSince).catch((error) => {
          console.error('[ai-usage] 读取按 Key 天快照失败，仅使用实时数据:', error);
          return [];
        }),
        repository.listHourlyStatsSince(sourceId, hourlyStart).catch((error) => {
          console.error('[ai-usage] 读取按 Key 小时快照失败，仅使用实时数据:', error);
          return [];
        }),
        repository.listPlatformDailyStatsSince(sourceId, dailyStart).catch((error) => {
          console.error('[ai-usage] 读取全平台天快照失败，仅使用实时数据:', error);
          return [];
        }),
        repository.listModelDailyStatsSince(sourceId, dailyStart).catch((error) => {
          console.error('[ai-usage] 读取模型分布快照失败，仅使用实时数据:', error);
          return [];
        }),
      ]);

      const dailyByKey = new Map<number, typeof snapshotDaily>();
      for (const row of snapshotDaily) {
        const list = dailyByKey.get(row.keyId) ?? [];
        list.push(row);
        dailyByKey.set(row.keyId, list);
      }
      const hourlyByKey = new Map<number, typeof snapshotHourly>();
      for (const row of snapshotHourly) {
        const list = hourlyByKey.get(row.keyId) ?? [];
        list.push(row);
        hourlyByKey.set(row.keyId, list);
      }

      // 快照缺失的 Key 回退到完整窗口拉取，保证首次部署/新 Key 不丢历史。
      const scopedKeyRefs = keyRefs.map((key) => ({
        ...key,
        hourlyStart: hourlyByKey.has(key.id) ? liveSince : hourlyStart,
        dailyStart: dailyByKey.has(key.id) ? liveSince : dailyStart,
      }));

      const [dailyRaw, modelsRaw, keyResult] = await Promise.all([
        requestJson(baseUrl, config.apiKey, buildTrendPath({
          start_date: platformRows.length > 0 ? liveSince : dailyStart,
          end_date: endDate,
          granularity: 'day',
        }), REQUEST_TIMEOUT_MS),
        requestJson(baseUrl, config.apiKey, `/admin/dashboard/models?${new URLSearchParams({
          start_date: modelRows.length > 0 ? endDate : dailyStart,
          end_date: endDate,
          timezone: TIME_ZONE,
        }).toString()}`, REQUEST_TIMEOUT_MS),
        fetchKeySeries(baseUrl, config.apiKey, scopedKeyRefs, endDate),
      ]);

      const mergedKeys = keyResult.series.map((series) => ({
        ...series,
        hourly: mergeHourlySeries(hourlyByKey.get(series.keyId) ?? [], series.hourly),
        daily: mergeDailySeries(dailyByKey.get(series.keyId) ?? [], series.daily),
      }));

      // 天维度窗口起点：快照 + 实时明细里最早的一天（不超过 168 天上限），
      // 快照逐日累积后窗口会自然向后延伸。
      const dataEarliestDay = mergedKeys
        .flatMap((series) => series.daily.map((point) => point.date))
        .reduce<string>((earliest, day) => (!earliest || day < earliest ? day : earliest), "");
      const earliestDay = dataEarliestDay && dataEarliestDay > dailyStart ? dataEarliestDay : dailyStart;

      const result: AiUsageAnalysisResult = {
        ok: true,
        error: null,
        data: {
          startDate: earliestDay,
          endDate,
          hourlyStartDate: hourlyStart,
          hourlyWindowDays: HOURLY_WINDOW_DAYS,
          dailyWindowDays: DAILY_WINDOW_DAYS,
          aggregate: {
            // 单车视图：全局趋势接口无账号过滤，用该账号 Key 的趋势汇总为“全部汇总”。
            daily: options.accountId === undefined
              ? mergeDailySeries(platformRows, parseTrend(dailyRaw))
              : mergeTrend(mergedKeys.map((series) => series.daily)),
            models: modelRows.length > 0
              ? mergeModelStats(modelRows, parseModels(modelsRaw))
              : parseModels(modelsRaw),
          },
          keys: mergedKeys,
          failures: keyResult.failures,
          updatedAt: Date.now(),
        },
      };
      return result;
    });
  } catch (error) {
    // 失败不写缓存：下一次触发会重试。
    return {
      ok: false,
      data: null,
      error: error instanceof Error ? error.message : '用量分析数据拉取失败',
    };
  }
}