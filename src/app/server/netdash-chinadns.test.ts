import assert from 'node:assert/strict';
import test from 'node:test';

import { handleChinaDns } from '@/app/server/netdash-chinadns.server';

const owner = { authenticated: true, principal: 'session', isOwner: true } as const;
const origin = 'https://home.test';
const url = `${origin}/api/netdash/chinadns`;
const status = {
  running: true,
  pid: 16924,
  version: 'ChinaDNS-NG 2025.08.09 23af4b1',
  listen: '127.0.0.1:15355',
  defaultTag: 'chn',
  chinaDns: ['223.5.5.5', '119.29.29.29'],
  trustDns: ['127.0.0.1#1053'],
  gfwlistFile: '/etc/chinadns-ng/gfwlist.txt',
  gfwlistCount: 9135,
  timeoutSec: 2,
  cache: 4096,
  cacheStale: 86400,
};
const configure = {
  action: 'configure',
  chinaDns: ['223.5.5.5', '119.29.29.29'],
  trustDns: ['127.0.0.1#1053'],
  timeoutSec: 2,
  cache: 4096,
  cacheStale: 86400,
};

function post(body: unknown, source = origin) {
  return new Request(url, {
    method: 'POST',
    headers: { origin: source, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('仅允许 OWNER 会话读写，拒绝跨源、非 JSON 和无效配置，不调用 ubus', async () => {
  let calls = 0;
  const rpc = async () => { calls++; return {}; };
  for (const request of [new Request(url), post(configure)]) {
    assert.equal((await handleChinaDns(request, { ...owner, authenticated: false }, rpc)).status, 401);
    assert.equal((await handleChinaDns(request, { ...owner, principal: 'bearer' }, rpc)).status, 401);
    assert.equal((await handleChinaDns(request, { ...owner, isOwner: false }, rpc)).status, 403);
  }
  assert.equal((await handleChinaDns(post(configure, 'https://other.test'), owner, rpc)).status, 403);
  const plain = post(configure);
  plain.headers.set('content-type', 'text/plain');
  assert.equal((await handleChinaDns(plain, owner, rpc)).status, 415);
  const invalidBodies = [
    null, {}, { action: 'configure' },
    { ...configure, chinaDns: [] },
    { ...configure, chinaDns: ['223.5.5.999'] },
    { ...configure, trustDns: ['127.0.0.1:1053'] },
    { ...configure, timeoutSec: 0 },
    { ...configure, timeoutSec: 11 },
    { ...configure, cache: -1 },
    { ...configure, cacheStale: 604801 },
    { ...configure, extra: true },
    { action: 'restart', extra: true },
    { action: 'unknown' },
  ];
  for (const body of invalidBodies) {
    const response = await handleChinaDns(post(body), owner, rpc);
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, 'string');
  }
  assert.equal(calls, 0);
});

test('status 返回校验后的状态；configure/restart 调用 ubus 后回读状态', async () => {
  const calls: unknown[] = [];
  const rpc = async (request: unknown) => {
    calls.push(request);
    if ((request as { method?: string }).method === 'configure') return { ok: true };
    if ((request as { method?: string }).method === 'restart') return { ok: true };
    return status;
  };

  const read = await handleChinaDns(new Request(url), owner, rpc);
  assert.equal(read.status, 200);
  assert.deepEqual(await read.json(), { status });
  assert.equal(calls.length, 1);

  calls.length = 0;
  const saved = await handleChinaDns(post(configure), owner, rpc);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { status });
  assert.deepEqual(calls, [
    {
      object: 'homeops.chinadns', method: 'configure',
      args: {
        chinaDns: configure.chinaDns, trustDns: configure.trustDns,
        timeoutSec: configure.timeoutSec, cache: configure.cache, cacheStale: configure.cacheStale,
      },
    },
    { object: 'homeops.chinadns', method: 'status' },
  ]);

  calls.length = 0;
  const restarted = await handleChinaDns(post({ action: 'restart' }), owner, rpc);
  assert.equal(restarted.status, 200);
  assert.deepEqual(await restarted.json(), { status });
  assert.deepEqual(calls, [
    { object: 'homeops.chinadns', method: 'restart' },
    { object: 'homeops.chinadns', method: 'status' },
  ]);
});

test('上游错误和损坏数据返回 502，不暴露底层异常', async () => {
  const rpcError = async () => { throw new Error('secret'); };
  for (const request of [new Request(url), post(configure), post({ action: 'restart' })]) {
    const response = await handleChinaDns(request, owner, rpcError);
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(typeof error, 'string');
    assert.notEqual(error, 'secret');
  }
  for (const result of [{ error: '配置失败' }, {}, { ok: false }, { status: 'bad' }, null]) {
    const response = await handleChinaDns(new Request(url), owner, async () => {
      if (result === null) throw new Error('secret');
      return result;
    });
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(typeof error, 'string');
    assert.notEqual(error, 'secret');
  }
  const failedConfigure = await handleChinaDns(post(configure), owner, async (request) => {
    if ((request as { method?: string }).method === 'configure') return { error: 'invalid_config' };
    return status;
  });
  assert.equal(failedConfigure.status, 502);
  assert.equal((await failedConfigure.json()).error, 'invalid_config');
});
