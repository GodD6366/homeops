export const NETDASH_CACHE_MAX_BYTES = 100 * 1024 * 1024;

export const NETDASH_CACHE_KEYS = {
  aggregate: 'netdash:aggregate',
  xiaomi: 'netdash:source:xiaomi',
  openwrt: 'netdash:source:openwrt',
  nikki: 'netdash:source:nikki',
  chinadns: 'netdash:source:chinadns',
  flows: 'netdash:source:flows',
  proxyDetails: 'netdash:source:proxy-details',
  mihomoController: 'netdash:mihomo:controller',
  adguard: 'netdash:source:adguard',
  serviceTests: 'netdash:source:service-tests',
  trends: 'netdash:trends',
  anomalyConfig: 'netdash:config:anomaly',
  deviceOwners: 'netdash:config:device-owners',
} as const;

interface NetDashCacheEntry {
  value: unknown;
  size: number;
  expiresAt: number;
  staleUntil: number;
  lastAccessedAt: number;
}

interface NetDashCacheState {
  entries: Map<string, NetDashCacheEntry>;
  inFlight: Map<string, Promise<unknown>>;
  revisions: Map<string, number>;
  totalBytes: number;
}

const globalForNetDashCache = globalThis as typeof globalThis & {
  netDashResultCache?: NetDashCacheState;
};

function getState(): NetDashCacheState {
  if (!globalForNetDashCache.netDashResultCache) {
    globalForNetDashCache.netDashResultCache = {
      entries: new Map(),
      inFlight: new Map(),
      revisions: new Map(),
      totalBytes: 0,
    };
  }
  return globalForNetDashCache.netDashResultCache;
}

function deleteEntry(state: NetDashCacheState, key: string): void {
  const entry = state.entries.get(key);
  if (!entry) return;
  state.entries.delete(key);
  state.totalBytes = Math.max(0, state.totalBytes - entry.size);
}

function pruneExpired(state: NetDashCacheState, now: number): void {
  for (const [key, entry] of state.entries) {
    if (entry.staleUntil <= now) deleteEntry(state, key);
  }
}

function estimateSize(value: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return null;
  }
}

export function setNetDashCachedResult<T>(
  key: string,
  value: T,
  ttlMs: number,
  staleTtlMs = 0,
): T {
  const state = getState();
  const now = Date.now();
  const size = estimateSize(value);
  deleteEntry(state, key);
  pruneExpired(state, now);
  if (size == null || size > NETDASH_CACHE_MAX_BYTES) return value;

  while (state.totalBytes + size > NETDASH_CACHE_MAX_BYTES && state.entries.size > 0) {
    let oldestKey: string | null = null;
    let oldestAccess = Number.POSITIVE_INFINITY;
    for (const [entryKey, entry] of state.entries) {
      if (entry.lastAccessedAt < oldestAccess) {
        oldestKey = entryKey;
        oldestAccess = entry.lastAccessedAt;
      }
    }
    if (!oldestKey) break;
    deleteEntry(state, oldestKey);
  }

  const freshUntil = Number.isFinite(ttlMs) ? now + Math.max(0, ttlMs) : Number.POSITIVE_INFINITY;
  const staleUntil = Number.isFinite(freshUntil) && Number.isFinite(staleTtlMs)
    ? freshUntil + Math.max(0, staleTtlMs)
    : Number.POSITIVE_INFINITY;

  state.entries.set(key, {
    value,
    size,
    expiresAt: freshUntil,
    staleUntil,
    lastAccessedAt: now,
  });
  state.totalBytes += size;
  return value;
}

function startRefresh<T>(
  state: NetDashCacheState,
  key: string,
  ttlMs: number,
  staleTtlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const existingRequest = state.inFlight.get(key);
  if (existingRequest) return existingRequest as Promise<T>;

  const revision = state.revisions.get(key) ?? 0;
  const request = loader()
    .then((value) => (
      (state.revisions.get(key) ?? 0) === revision
        ? setNetDashCachedResult(key, value, ttlMs, staleTtlMs)
        : value
    ))
    .finally(() => {
      if (state.inFlight.get(key) === request) state.inFlight.delete(key);
    });
  state.inFlight.set(key, request);
  return request;
}

/** 仅用于先展示上次采样。读取不会延长有效期，也不会触发采集。 */
export function peekNetDashCachedResult<T>(key: string): T | undefined {
  const entry = getState().entries.get(key);
  return entry && entry.staleUntil > Date.now() ? entry.value as T : undefined;
}

export async function getNetDashCachedResult<T>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  options?: { forceRefresh?: boolean; staleTtlMs?: number },
): Promise<T> {
  const state = getState();
  const now = Date.now();
  const cached = state.entries.get(key);
  if (!options?.forceRefresh && cached && cached.expiresAt > now) {
    cached.lastAccessedAt = now;
    return cached.value as T;
  }
  if (cached && cached.staleUntil <= now) deleteEntry(state, key);

  return startRefresh(state, key, ttlMs, options?.staleTtlMs ?? 0, loader);
}

/**
 * Stale-While-Revalidate 缓存：
 * - freshTtlMs 内直接返回；
 * - 过期但未超过 freshTtlMs + staleTtlMs 时立刻返回旧值，并在后台单飞刷新；
 * - 彻底过期或冷启动时才阻塞等待 loader。
 */
export async function getNetDashSwrCachedResult<T>(
  key: string,
  freshTtlMs: number,
  staleTtlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  const state = getState();
  const now = Date.now();
  const cached = state.entries.get(key);
  if (cached && cached.expiresAt > now) {
    cached.lastAccessedAt = now;
    return cached.value as T;
  }
  if (cached && cached.staleUntil > now) {
    cached.lastAccessedAt = now;
    void startRefresh(state, key, freshTtlMs, staleTtlMs, loader).catch((error) => {
      console.error(`NetDash SWR 后台刷新失败 (${key}):`, error);
    });
    return cached.value as T;
  }
  if (cached) deleteEntry(state, key);

  return startRefresh(state, key, freshTtlMs, staleTtlMs, loader);
}

export function invalidateNetDashCache(...keys: string[]): void {
  const state = getState();
  keys.forEach((key) => {
    deleteEntry(state, key);
    state.inFlight.delete(key);
    state.revisions.set(key, (state.revisions.get(key) ?? 0) + 1);
  });
}

export function getNetDashCacheStats(): { entries: number; inFlight: number; totalBytes: number; maxBytes: number } {
  const state = getState();
  pruneExpired(state, Date.now());
  return {
    entries: state.entries.size,
    inFlight: state.inFlight.size,
    totalBytes: state.totalBytes,
    maxBytes: NETDASH_CACHE_MAX_BYTES,
  };
}
