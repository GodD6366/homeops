import { isDemoHome } from '@/app/server/smart-home/private-site';
import { getRepositories } from '@/app/server/repositories';

export type NetworkServiceId = 'google' | 'openai' | 'youtube' | 'bilibili' | 'taobao';

export interface NetworkServiceProbePoint {
  timestamp: number;
  ok: boolean;
  status: number | null;
  dnsMs: number;
  httpsMs: number;
  totalMs: number;
  address: string | null;
  error: string | null;
}

export interface NetworkServiceProbe {
  id: NetworkServiceId;
  name: string;
  host: string;
  current: NetworkServiceProbePoint | null;
  history: NetworkServiceProbePoint[];
}

export interface NetworkServiceMonitor {
  intervalMs: number;
  updatedAt: number;
  services: NetworkServiceProbe[];
}

interface ProbeTarget {
  id: NetworkServiceId;
  name: string;
  url: string;
  acceptedStatuses: number[];
  /** 可信延迟上限（ms）：成功但耗时超过该值视为测量异常（代理绕行、DNS 挂起等），直接丢弃 */
  maxPlausibleTotalMs: number;
}

interface ProbeState {
  history: Record<NetworkServiceId, NetworkServiceProbePoint[]>;
  latest: Record<NetworkServiceId, NetworkServiceProbePoint | null>;
  updatedAt: number;
  inFlight: Promise<void> | null;
  historyLoadInFlight: Promise<void> | null;
  historyLoaded: boolean;
  timer: ReturnType<typeof setInterval> | null;
  timerIntervalMs: number | null;
}

const PROBE_INTERVAL_MS = 30 * 60_000;
const PROBE_TIMEOUT_MS = 8_000;
const HISTORY_RETENTION_MS = 7 * 24 * 60 * 60_000;

// 仅过滤明显失真的时钟/挂起极值（> 30s），保留真实高延迟样本以便异常检测及时感知拥塞。
const MAX_PLAUSIBLE_TOTAL_MS = 30_000;

const TARGETS: ProbeTarget[] = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/generate_204', acceptedStatuses: [204], maxPlausibleTotalMs: MAX_PLAUSIBLE_TOTAL_MS },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1/models', acceptedStatuses: [200, 401], maxPlausibleTotalMs: MAX_PLAUSIBLE_TOTAL_MS },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/generate_204', acceptedStatuses: [204], maxPlausibleTotalMs: MAX_PLAUSIBLE_TOTAL_MS },
  { id: 'bilibili', name: '哔哩哔哩', url: 'https://www.bilibili.com/', acceptedStatuses: [200], maxPlausibleTotalMs: MAX_PLAUSIBLE_TOTAL_MS },
  { id: 'taobao', name: '淘宝', url: 'https://www.taobao.com/', acceptedStatuses: [200], maxPlausibleTotalMs: MAX_PLAUSIBLE_TOTAL_MS },
];

const GLOBAL_STATE_KEY = '__netdashNetworkServiceProbeState';

function createState(): ProbeState {
  return {
    history: { google: [], openai: [], youtube: [], bilibili: [], taobao: [] },
    latest: { google: null, openai: null, youtube: null, bilibili: null, taobao: null },
    updatedAt: 0,
    inFlight: null,
    historyLoadInFlight: null,
    historyLoaded: false,
    timer: null,
    timerIntervalMs: null,
  };
}

function getState(): ProbeState {
  const globalState = globalThis as typeof globalThis & { [GLOBAL_STATE_KEY]?: ProbeState };
  const state = globalState[GLOBAL_STATE_KEY] ?? createState();
  TARGETS.forEach((target) => {
    state.history[target.id] ??= [];
    state.latest ??= { google: null, openai: null, youtube: null, bilibili: null, taobao: null };
  });
  state.inFlight ??= null;
  state.historyLoadInFlight ??= null;
  state.historyLoaded ??= false;
  state.timer ??= null;
  state.timerIntervalMs ??= null;
  globalState[GLOBAL_STATE_KEY] = state;
  return state;
}

function elapsedMs(startedAt: bigint): number {
  return Number(process.hrtime.bigint() - startedAt) / 1_000_000;
}

async function lookupHostname(host: string) {
  // Instrumentation is bundled by webpack in development, so keep this Node builtin external.
  const { lookup } = await import(/* webpackIgnore: true */ 'node:dns/promises');
  return lookup(host);
}

async function probeTarget(target: ProbeTarget): Promise<NetworkServiceProbePoint> {
  const timestamp = Date.now();
  const host = new URL(target.url).hostname;
  let address: string | null = null;
  let dnsMs = 0;
  try {
    const dnsStartedAt = process.hrtime.bigint();
    const result = await lookupHostname(host);
    dnsMs = elapsedMs(dnsStartedAt);
    address = result.address;

    const httpsStartedAt = process.hrtime.bigint();
    const response = await fetch(target.url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      headers: { 'User-Agent': 'NetDash-Service-Probe/1.0' },
    });
    const httpsMs = elapsedMs(httpsStartedAt);
    await response.body?.cancel();
    const ok = target.acceptedStatuses.includes(response.status);
    return {
      timestamp,
      ok,
      status: response.status,
      dnsMs,
      httpsMs,
      totalMs: dnsMs + httpsMs,
      address,
      error: ok ? null : `HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      timestamp,
      ok: false,
      status: null,
      dnsMs,
      httpsMs: 0,
      totalMs: Date.now() - timestamp,
      address,
      error: error instanceof Error ? error.message : '网络测试失败',
    };
  }
}

function isNetworkServiceId(value: string): value is NetworkServiceId {
  return TARGETS.some((target) => target.id === value);
}

/**
 * 判断探测点是否为延迟异常数据。
 * 仅针对成功点：失败点本身已按失败处理；成功但耗时超过可信上限的点
 * （如代理绕行、DNS 挂起导致的 12s+ 尖刺）属于测量噪声，应丢弃。
 */
function isAnomalousLatency(target: ProbeTarget, point: Pick<NetworkServiceProbePoint, 'ok' | 'totalMs'>): boolean {
  return point.ok && point.totalMs > target.maxPlausibleTotalMs;
}

// 保留全部历史点（含失败点），仅按保留期裁剪。
// 失败点在展示时由前端以断点/标记呈现，用于计算可用性。
function trimHistory(history: NetworkServiceProbePoint[], now = Date.now()): NetworkServiceProbePoint[] {
  const cutoff = now - HISTORY_RETENTION_MS;
  return history.filter((point) => point.timestamp >= cutoff);
}

async function loadHistory(): Promise<void> {
  const state = getState();
  if (state.historyLoaded) return;
  if (state.historyLoadInFlight) return state.historyLoadInFlight;

  state.historyLoadInFlight = (async () => {
    try {
      const cutoff = BigInt(Date.now() - HISTORY_RETENTION_MS);
      const rows = await getRepositories().netdash.listServiceProbesSince(cutoff);
      TARGETS.forEach((target) => {
        state.history[target.id] = [];
      });
      rows.forEach((row) => {
        if (!isNetworkServiceId(row.serviceId)) return;
        const target = TARGETS.find((item) => item.id === row.serviceId);
        // 过滤存量历史中的延迟异常点，避免旧脏数据继续污染趋势与可用性
        if (target && isAnomalousLatency(target, { ok: row.ok, totalMs: row.totalMs })) return;
        const point = {
          timestamp: Number(row.timestamp),
          ok: row.ok,
          status: row.status,
          dnsMs: row.dnsMs,
          httpsMs: row.httpsMs,
          totalMs: row.totalMs,
          address: row.address,
          error: row.error,
        };
        state.latest[row.serviceId] = point;
        state.history[row.serviceId].push(point);
      });
      TARGETS.forEach((target) => {
        state.history[target.id] = trimHistory(state.history[target.id]);
      });
    } catch (error) {
      console.error('常用网络服务测试历史读取失败:', error);
    } finally {
      state.historyLoaded = true;
    }
  })().finally(() => {
    state.historyLoadInFlight = null;
  });
  return state.historyLoadInFlight;
}

async function persistResults(results: Array<NetworkServiceProbePoint | null>): Promise<void> {
  const cutoff = BigInt(Date.now() - HISTORY_RETENTION_MS);
  const rows = TARGETS.flatMap((target, index) => {
    const point = results[index];
    if (!point) return [];
    return [{
      serviceId: target.id,
      timestamp: BigInt(point.timestamp),
      ok: point.ok,
      status: point.status,
      dnsMs: point.dnsMs,
      httpsMs: point.httpsMs,
      totalMs: point.totalMs,
      address: point.address,
      error: point.error,
    }];
  });
  if (rows.length > 0) await getRepositories().netdash.createServiceProbes(rows);
  await getRepositories().netdash.deleteServiceProbesOlderThan(cutoff);
}

async function refreshProbes(): Promise<void> {
  const state = getState();
  if (state.inFlight) return state.inFlight;
  state.inFlight = (async () => {
    const results = await Promise.all(TARGETS.map(probeTarget));
    results.forEach((point, index) => {
      const target = TARGETS[index];
      // 丢弃延迟异常数据：保留最近一次可信结果，避免尖刺污染当前值与趋势
      if (isAnomalousLatency(target, point)) {
        console.warn(`服务检测丢弃异常数据: ${target.name} ${point.totalMs.toFixed(0)}ms 超过上限 ${target.maxPlausibleTotalMs}ms`);
        return;
      }
      state.latest[target.id] = point;
      state.history[target.id] = trimHistory([...state.history[target.id], point]);
    });
    state.updatedAt = Date.now();
    try {
      // 延迟异常点不落库（对应位置为 null），保持存量数据干净
      await persistResults(results.map((point, index) =>
        isAnomalousLatency(TARGETS[index], point) ? null : point
      ));
    } catch (error) {
      console.error('常用网络服务测试结果持久化失败:', error);
    }
  })().finally(() => {
    state.inFlight = null;
  });
  return state.inFlight;
}

function ensureProbeTimer(): void {
  const state = getState();
  if (state.timer && state.timerIntervalMs === PROBE_INTERVAL_MS) return;
  if (state.timer) clearInterval(state.timer);
  state.timer = setInterval(() => {
    void refreshProbes();
  }, PROBE_INTERVAL_MS);
  state.timerIntervalMs = PROBE_INTERVAL_MS;
  state.timer.unref();
}

async function warmUpProbes(): Promise<void> {
  const state = getState();
  await loadHistory();
  const hasHistory = TARGETS.some((target) => state.history[target.id].length > 0);
  if (!hasHistory || Date.now() - state.updatedAt >= PROBE_INTERVAL_MS) {
    await refreshProbes();
  }
}

export function ensureNetworkServiceProbeScheduler(): void {
  ensureProbeTimer();
  void warmUpProbes().catch((error) => {
    console.error('常用网络服务测试启动任务失败:', error);
  });
}

export async function getNetworkServiceMonitor(): Promise<NetworkServiceMonitor> {
  const state = getState();
  await loadHistory();
  const hasHistory = TARGETS.some((target) => state.history[target.id].length > 0);
  if (!hasHistory && !isDemoHome()) {
    // 冷启动且数据库无历史时触发后台探测，不阻塞大盘首屏 HTTP 响应。
    void refreshProbes().catch((error) => {
      console.error('常用网络服务首次探测失败:', error);
    });
  } else if (!isDemoHome() && Date.now() - state.updatedAt >= PROBE_INTERVAL_MS) {
    void refreshProbes().catch((error) => {
      console.error('常用网络服务后台刷新失败:', error);
    });
  }

  return {
    intervalMs: PROBE_INTERVAL_MS,
    updatedAt: state.updatedAt,
    services: TARGETS.map((target) => {
      const history = state.history[target.id];
      return {
        id: target.id,
        name: target.name,
        host: new URL(target.url).hostname,
        current: state.latest[target.id],
        history: [...history],
      };
    }),
  };
}
