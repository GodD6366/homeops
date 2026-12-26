import assert from 'node:assert/strict';
import test from 'node:test';

import { handleDeviceLimits } from '@/app/server/netdash-device-limits.server';

const owner = { authenticated: true, principal: 'session', isOwner: true } as const;
const origin = 'https://home.test';
const url = `${origin}/api/netdash/device-limits`;
const mac = 'AA:BB:CC:DD:EE:FF';
const max = { upload: 1000, download: 1000, connections: 65535, newPerSecond: 10000 };
const zero = { upload: 0, download: 0, connections: 0, newPerSecond: 0 };
function post(body: unknown, source = origin) {
  return new Request(url, {
    method: 'POST', headers: { origin: source, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('仅允许 OWNER 会话读写，拒绝跨源、无效 MAC 和无效速率，不调用 ubus', async () => {
  let calls = 0;
  const rpc = async () => { calls++; return {}; };
  for (const req of [new Request(url), post({ mac, ...max })]) {
    assert.equal((await handleDeviceLimits(req, { ...owner, authenticated: false }, rpc)).status, 401);
    assert.equal((await handleDeviceLimits(req, { ...owner, principal: 'bearer' }, rpc)).status, 401);
    assert.equal((await handleDeviceLimits(req, { ...owner, isOwner: false }, rpc)).status, 403);
  }
  assert.equal((await handleDeviceLimits(post({ mac, ...zero }, 'https://other.test'), owner, rpc)).status, 403);
  const plain = post({ mac, ...max });
  plain.headers.set('content-type', 'text/plain');
  assert.equal((await handleDeviceLimits(plain, owner, rpc)).status, 415);
  for (const body of [null, {}, { mac: 'aa-bb', ...max }, { mac, ...max, extra: true },
    ...Object.entries(max).flatMap(([key, limit]) => [undefined, null, -1, limit + 1, 1.2, '5', false]
      .map((value) => ({ mac, ...max, [key]: value })))]) {
    const response = await handleDeviceLimits(post(body), owner, rpc);
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, 'string');
  }
  assert.equal(calls, 0);
});

test('policies/configure 参数、边界、保留零值及全零解除', async () => {
  for (const policy of [undefined, max, { ...zero, download: 1 }, zero]) {
    const req = policy ? post({ mac: mac.toLowerCase(), ...policy }) : new Request(url);
    const response = await handleDeviceLimits(req, owner, async (rpc) => {
      assert.deepEqual(rpc, {
        object: 'homeops.upload', method: policy ? 'configure' : 'policies', args: policy ? { mac, ...policy } : {},
      });
      return { policies: policy === zero ? {} : { [mac.toLowerCase()]: policy ?? max } };
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { policies: policy === zero ? {} : { [mac]: policy ?? max } });
  }
});

test('上游错误和损坏数据返回 502，不暴露底层异常', async () => {
  for (const result of [{ error: '配置失败' }, {}, { policies: [] }, { policies: { x: max } }, { policies: { [mac]: { ...max, upload: -1 } } }, null]) {
    const response = await handleDeviceLimits(new Request(url), owner, async () => {
      if (!result) throw new Error('secret');
      return result;
    });
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.equal(typeof error, 'string');
    assert.notEqual(error, 'secret');
    if (result?.error) assert.equal(error, result.error);
  }
});
