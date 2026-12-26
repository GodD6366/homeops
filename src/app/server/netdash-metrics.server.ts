import { getRepositories } from '@/app/server/repositories';
import { getNetDashCachedResult, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { DEFAULT_NETDASH_CONFIG, getNetDashConfig } from '@/app/server/netdash-config.server';
import {
  getNetDashSources,
  runNetDashAnomalyInspection,
} from '@/app/server/netdash-dashboard.server';

// NetDash 本地时序采样（PostgreSQL / SQLite 持久化，60 秒粒度，保留 7 天）
// series 命名规范：<source>.<维度>，如 router.wan.up / adguard.dns.queries

export const NETDASH_METRIC_SERIES = {
  routerCpu: 'router.cpu',
  routerMemory: 'router.memory',
  wanUp: 'router.wan.up',
  wanDown: 'router.wan.down',
  online: 'router.online',
  connections: 'router.connections',
  dnsQueries: 'adguard.dns.queries',
  dnsBlocked: 'adguard.dns.blocked',
  dnsBlockRate: 'adguard.dns.blockRate',
  dnsSuccessRate: 'adguard.dns.successRate',
} as const;

export type NetDashMetricSeries = (typeof NETDASH_METRIC_SERIES)[keyof typeof NETDASH_METRIC_SERIES];

const ALL_TREND_SERIES: NetDashMetricSeries[] = Object.values(NETDASH_METRIC_SERIES);
// 滚动累计型计数取桶末值而非桶均值，避免前端相邻桶差分时出现毛刺
const LAST_VALUE_SERIES = new Set<string>([
  NETDASH_METRIC_SERIES.dnsQueries,
  NETDASH_METRIC_SERIES.dnsBlocked,
]);

export const NETDASH_TREND_BUCKET_MS = 5 * 60_000;
export const NETDASH_METRIC_INTERVAL_MS = 60_000;
export const NETDASH_METRIC_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const NETDASH_DEFAULT_TREND_RANGE_MS = 24 * 60 * 60_000;
export const NETDASH_DEFAULT_TREND_POINT_COUNT = NETDASH_DEFAULT_TREND_RANGE_MS / NETDASH_TREND_BUCKET_MS;
const CLEANUP_INTERVAL_MS = 60 * 60_000;
const TRENDS_CACHE_TTL_MS = 30_000;

export interface NetDashTrendPoint {
  t: number;
  v: number | null;
}

export interface NetDashTrends {
  series: Partial<Record<NetDashMetricSeries, NetDashTrendPoint[]>>;
  bucketMs: number;
  rangeStart: number;
  rangeEnd: number;
  pointCount: number;
  generatedAt: number;
}

export function createEmptyNetDashTrends(
  rangeMs = NETDASH_DEFAULT_TREND_RANGE_MS,
  generatedAt = Date.now(),
): NetDashTrends {
  const bucketMs = NETDASH_TREND_BUCKET_MS;
  const pointCount = Math.max(1, Math.ceil(rangeMs / bucketMs));
  const rangeEnd = Math.floor(generatedAt / bucketMs) * bucketMs;
  const rangeStart = rangeEnd - (pointCount - 1) * bucketMs;
  const timestamps = Array.from({ length: pointCount }, (_, index) => rangeStart + index * bucketMs);
  const series: NetDashTrends['series'] = {};
  for (const name of ALL_TREND_SERIES) {
    series[name] = timestamps.map((t) => ({ t, v: null }));
  }
  return { series, bucketMs, rangeStart, rangeEnd, pointCount, generatedAt };
}

interface MetricSample {
  series: string;
  sampleAt: number;
  value: number;
}

interface NetDashMetricState {
  timer: ReturnType<typeof setInterval> | null;
  inFlight: Promise<void> | null;
  lastSampleAt: number;
  lastCleanupAt: number;
}

const globalForMetricState = globalThis as typeof globalThis & {
  netDashMetricState?: NetDashMetricState;
};

function getState(): NetDashMetricState {
  if (!globalForMetricState.netDashMetricState) {
    globalForMetricState.netDashMetricState = {
      timer: null,
      inFlight: null,
      lastSampleAt: 0,
      lastCleanupAt: 0,
    };
  }
  return globalForMetricState.netDashMetricState;
}

async function persistSamples(samples: MetricSample[]): Promise<void> {
  if (samples.length === 0) return;
  await getRepositories().netdash.createMetricSamples(
    samples.map((sample) => ({
      series: sample.series,
      sampleAt: BigInt(sample.sampleAt),
      value: sample.value,
    })),
  );
}

async function cleanOldSamplesIfNeeded(state: NetDashMetricState, now: number): Promise<void> {
  if (now - state.lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  state.lastCleanupAt = now;
  const cutoff = BigInt(now - NETDASH_METRIC_RETENTION_MS);
  await getRepositories().netdash.deleteMetricSamplesOlderThan(cutoff);
}

/**
 * 每 60s 后台统一执行：
 * 1. 并发采集主路由（OpenWrt / 小米）、Nikki、ChinaDNS、AdGuard 与服务探测；
 * 2. 落库分钟级趋势样本（关掉网页时 OpenWrt 也持续采样不断档）；
 * 3. 执行无人值守异常巡检、历史归档与 Bark 告警/恢复推送。
 */
export async function sampleNetDashMetrics(): Promise<void> {
  const state = getState();
  if (state.inFlight) return state.inFlight;
  state.inFlight = (async () => {
    try {
      const now = Date.now();
      const config = await getNetDashConfig().catch(() => DEFAULT_NETDASH_CONFIG);
      const sources = await getNetDashSources(config);
      const samples: MetricSample[] = [];
      const push = (series: string, value: number | null | undefined) => {
        if (typeof value === 'number' && Number.isFinite(value)) {
          samples.push({ series, sampleAt: now, value });
        }
      };

      const routerMetrics = sources.xiaomi.ok ? sources.xiaomi.data?.metrics : null;
      if (routerMetrics) {
        push(NETDASH_METRIC_SERIES.routerCpu, routerMetrics.cpuLoad);
        push(
          NETDASH_METRIC_SERIES.routerMemory,
          routerMetrics.memoryUsage != null ? routerMetrics.memoryUsage * 100 : null,
        );
        push(NETDASH_METRIC_SERIES.wanUp, routerMetrics.uploadBytesPerSecond);
        push(NETDASH_METRIC_SERIES.wanDown, routerMetrics.downloadBytesPerSecond);
        push(NETDASH_METRIC_SERIES.online, routerMetrics.onlineDevices);
        push(NETDASH_METRIC_SERIES.connections, routerMetrics.connectionCount);
      }

      const adguardData = sources.adguard.ok ? sources.adguard.data : null;
      if (adguardData) {
        const stats = adguardData.stats;
        if (stats) {
          push(NETDASH_METRIC_SERIES.dnsQueries, stats.numDnsQueries);
          push(NETDASH_METRIC_SERIES.dnsBlocked, stats.numBlockedFiltering);
          push(NETDASH_METRIC_SERIES.dnsBlockRate, stats.blockRate);
        }
        const quality = adguardData.queryQuality;
        if (quality && quality.total > 0) {
          push(NETDASH_METRIC_SERIES.dnsSuccessRate, (1 - quality.failures / quality.total) * 100);
        }
      }

      await Promise.all([
        persistSamples(samples),
        cleanOldSamplesIfNeeded(state, now),
        runNetDashAnomalyInspection({ sources, config, now }),
      ]);
      state.lastSampleAt = now;
    } catch (error) {
      console.error('NetDash 时序采样与巡检失败:', error);
    } finally {
      state.inFlight = null;
    }
  })();
  return state.inFlight;
}

export function ensureNetDashMetricScheduler(): void {
  const state = getState();
  if (state.timer) return;
  state.timer = setInterval(() => {
    void sampleNetDashMetrics();
  }, NETDASH_METRIC_INTERVAL_MS);
  state.timer.unref();
  // 启动后立即采样并巡检一次，让趋势与无人值守告警尽早生效
  void sampleNetDashMetrics();
}

/**
 * 查询时序趋势，按 5 分钟桶聚合，并用 null 补齐缺失桶。
 * 仅查询白名单 series 并带 30s 缓存，避免全表拉取无用序列。
 */
export async function getNetDashTrends(rangeMs = NETDASH_DEFAULT_TREND_RANGE_MS): Promise<NetDashTrends> {
  const normalizedRange = Math.max(60 * 60_000, Math.min(7 * 24 * 60 * 60_000, rangeMs));
  return getNetDashCachedResult(
    `${NETDASH_CACHE_KEYS.trends}:${normalizedRange}`,
    TRENDS_CACHE_TTL_MS,
    async () => {
      const emptyTrends = createEmptyNetDashTrends(normalizedRange);
      const { bucketMs, rangeStart, rangeEnd, pointCount } = emptyTrends;
      const cutoff = BigInt(rangeStart);
      // 同时兼容读取历史已落库的 xiaomi.* 路由指标（平滑过渡）
      const querySeries: string[] = [
        ...ALL_TREND_SERIES,
        'xiaomi.wan.up',
        'xiaomi.wan.down',
        'xiaomi.online',
        'xiaomi.cpu',
        'xiaomi.memory',
      ];
      const rows = await getRepositories().netdash.listMetricSamplesForSeries(querySeries, cutoff);

      const normalizeSeriesName = (raw: string): NetDashMetricSeries | null => {
        if ((ALL_TREND_SERIES as string[]).includes(raw)) return raw as NetDashMetricSeries;
        if (raw === 'xiaomi.wan.up') return NETDASH_METRIC_SERIES.wanUp;
        if (raw === 'xiaomi.wan.down') return NETDASH_METRIC_SERIES.wanDown;
        if (raw === 'xiaomi.online') return NETDASH_METRIC_SERIES.online;
        if (raw === 'xiaomi.cpu') return NETDASH_METRIC_SERIES.routerCpu;
        if (raw === 'xiaomi.memory') return NETDASH_METRIC_SERIES.routerMemory;
        return null;
      };

      const buckets = new Map<string, Map<number, { sum: number; count: number; last: number; lastAt: number }>>();
      for (const row of rows) {
        const mapped = normalizeSeriesName(row.series);
        if (!mapped) continue;
        const time = Number(row.sampleAt);
        const bucket = Math.floor(time / bucketMs) * bucketMs;
        if (bucket < rangeStart || bucket > rangeEnd) continue;
        const seriesMap = buckets.get(mapped) ?? new Map<number, { sum: number; count: number; last: number; lastAt: number }>();
        const entry = seriesMap.get(bucket) ?? { sum: 0, count: 0, last: row.value, lastAt: time };
        entry.sum += row.value;
        entry.count += 1;
        if (time >= entry.lastAt) {
          entry.last = row.value;
          entry.lastAt = time;
        }
        seriesMap.set(bucket, entry);
        buckets.set(mapped, seriesMap);
      }

      const series = emptyTrends.series;
      for (const name of ALL_TREND_SERIES) {
        const map = buckets.get(name);
        const useLast = LAST_VALUE_SERIES.has(name);
        series[name] = Array.from({ length: pointCount }, (_, index) => {
          const t = rangeStart + index * bucketMs;
          const entry = map?.get(t);
          return { t, v: entry ? (useLast ? entry.last : entry.sum / entry.count) : null };
        });
      }
      return { ...emptyTrends, series };
    },
  );
}
