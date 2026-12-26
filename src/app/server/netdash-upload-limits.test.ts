import assert from 'node:assert/strict';
import test from 'node:test';

import { handleUploadLimits } from '@/app/server/netdash-upload-limits.server';

const owner = { authenticated: true, principal: 'session', isOwner: true } as const;
const origin = 'https://home.test';
const url = `${origin}/api/netdash/upload-limits`;
const mac = 'AA:BB:CC:DD:EE:FF';
function post(body: unknown, source = origin) {
  return new Request(url, {
    method: 'POST', headers: { origin: source, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('仅允许 OWNER 会话读写，拒绝跨源、无效 MAC 和无效速率，不调用 ubus', async () => {
  let calls = 0;
  const rpc = async () => { calls++; return {}; };
  for (const req of [new Request(url), post({ mac, mbps: 5 })]) {
    assert.equal((await handleUploadLimits(req, { ...owner, authenticated: false }, rpc)).status, 401);
    assert.equal((await handleUploadLimits(req, { ...owner, principal: 'bearer' }, rpc)).status, 401);
    assert.equal((await handleUploadLimits(req, { ...owner, isOwner: false }, rpc)).status, 403);
  }
  assert.equal((await handleUploadLimits(post({ mac, mbps: null }, 'https://other.test'), owner, rpc)).status, 403);
  for (const body of [null, {}, { mac: 'aa-bb', mbps: 1 },
    ...[undefined, 0, -1, 1001, 1.2, '5', false].map((mbps) => ({ mac, mbps }))]) {
    const response = await handleUploadLimits(post(body), owner, rpc);
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, 'string');
  }
  assert.equal(calls, 0);
});

test('list/set 参数、边界、解除及 MAC 大写规范化', async () => {
  for (const mbps of [undefined, 1, 1000, null]) {
    const list = mbps === undefined;
    const req = list ? new Request(url) : post({ mac: mac.toLowerCase(), mbps });
    const response = await handleUploadLimits(req, owner, async (rpc) => {
      assert.deepEqual(rpc, {
        object: 'homeops.upload', method: list ? 'list' : 'set', args: list ? {} : { mac, mbps: mbps ?? 0 },
      });
      return { limits: mbps === null ? {} : { [mac.toLowerCase()]: mbps ?? 42 } };
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { limits: mbps === null ? {} : { [mac]: mbps ?? 42 } });
  }
});

test('上游错误和损坏数据返回 502，不暴露底层异常', async () => {
  for (const result of [{ error: '配置失败' }, {}, { limits: [] }, { limits: { x: 3 } }, { limits: { [mac]: 0 } }, null]) {
    const response = await handleUploadLimits(new Request(url), owner, async () => {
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
