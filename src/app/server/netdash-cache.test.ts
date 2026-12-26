import assert from 'node:assert/strict';
import test from 'node:test';

import {
  getNetDashCachedResult,
  getNetDashCacheStats,
  invalidateNetDashCache,
  NETDASH_CACHE_MAX_BYTES,
  setNetDashCachedResult,
} from '@/app/server/netdash-cache.server';

test('reuses cached results during the TTL', async () => {
  const key = 'test:reuse';
  invalidateNetDashCache(key);
  let loads = 0;
  const loader = async () => ({ value: ++loads });
  const first = await getNetDashCachedResult(key, 5000, loader);
  const second = await getNetDashCachedResult(key, 5000, loader);
  assert.deepEqual(first, { value: 1 });
  assert.deepEqual(second, { value: 1 });
  assert.equal(loads, 1);
});

test('coalesces concurrent cache misses', async () => {
  const key = 'test:concurrent';
  invalidateNetDashCache(key);
  let loads = 0;
  const loader = async () => {
    loads += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { ok: true };
  };
  const results = await Promise.all([
    getNetDashCachedResult(key, 5000, loader),
    getNetDashCachedResult(key, 5000, loader),
    getNetDashCachedResult(key, 5000, loader),
  ]);
  assert.equal(loads, 1);
  assert.ok(results.every((result) => result.ok));
});

test('does not restore stale data when an in-flight request is invalidated', async () => {
  const key = 'test:invalidate-in-flight';
  invalidateNetDashCache(key);
  let releaseFirstLoad: (() => void) | undefined;
  const firstLoad = getNetDashCachedResult(key, 5000, async () => {
    await new Promise<void>((resolve) => {
      releaseFirstLoad = resolve;
    });
    return { value: 'stale' };
  });

  await new Promise((resolve) => setTimeout(resolve, 0));
  invalidateNetDashCache(key);
  const fresh = await getNetDashCachedResult(key, 5000, async () => ({ value: 'fresh' }));
  releaseFirstLoad?.();
  await firstLoad;

  const cached = await getNetDashCachedResult(key, 5000, async () => ({ value: 'unexpected' }));
  assert.deepEqual(fresh, { value: 'fresh' });
  assert.deepEqual(cached, { value: 'fresh' });
});

test('never reports memory usage above 100 MiB', () => {
  const key = 'test:size';
  setNetDashCachedResult(key, { payload: 'cached result' }, 5000);
  const stats = getNetDashCacheStats();
  assert.equal(stats.maxBytes, NETDASH_CACHE_MAX_BYTES);
  assert.ok(stats.totalBytes <= NETDASH_CACHE_MAX_BYTES);
});
