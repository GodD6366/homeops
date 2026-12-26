/**
 * AI 用量实时查询的按需缓存。
 *
 * 实时口径（账号额度窗口、元数据、今日费用、运维快照等）不再由后台任务
 * 周期性拉取：只有页面/接口被触发时才请求 sub2api，10 分钟内复用同一结果。
 * 历史口径由每日快照任务落库（见 ai-usage-snapshot.server.ts），不经过这里。
 *
 * - 同一 key 的并发请求合并为一次上游拉取；
 * - 失败不写入缓存（下一次触发会重试）；
 * - 配置保存或换车状态变化时调用 invalidateAiUsageLiveCache() 立即失效。
 */

/** 实时结果复用窗口：10 分钟。 */
const LIVE_CACHE_TTL_MS = 10 * 60_000;

interface LiveCacheEntry {
  value: unknown;
  storedAt: number;
}

interface LiveCacheState {
  entries: Map<string, LiveCacheEntry>;
  pending: Map<string, Promise<unknown>>;
}

const globalForLiveCache = globalThis as typeof globalThis & {
  aiUsageLiveCache?: LiveCacheState;
};

function getState(): LiveCacheState {
  globalForLiveCache.aiUsageLiveCache ??= { entries: new Map(), pending: new Map() };
  return globalForLiveCache.aiUsageLiveCache;
}

export const AI_USAGE_LIVE_CACHE_TTL_MS = LIVE_CACHE_TTL_MS;

/**
 * 读取实时结果：命中且未过期直接复用；否则触发一次上游拉取（同 key 并发合并）。
 * 上游抛错时不缓存，错误原样抛出由调用方降级。
 */
export async function withAiUsageLiveCache<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const state = getState();
  const cached = state.entries.get(key);
  if (cached && Date.now() - cached.storedAt < LIVE_CACHE_TTL_MS) {
    return cached.value as T;
  }
  const pending = state.pending.get(key);
  if (pending) return pending as Promise<T>;

  const task = (async (): Promise<T> => {
    try {
      const value = await loader();
      state.entries.set(key, { value, storedAt: Date.now() });
      return value;
    } finally {
      state.pending.delete(key);
    }
  })();
  state.pending.set(key, task as Promise<unknown>);
  return task;
}

/** 配置保存、换车或策略变更后立即失效，避免最长 10 分钟的旧数据。 */
export function invalidateAiUsageLiveCache(): void {
  getState().entries.clear();
}
