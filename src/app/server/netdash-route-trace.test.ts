import assert from 'node:assert/strict';
import test from 'node:test';
import { handleRouteTrace, isChinaDirectByRule } from './netdash-route-trace.server';

const owner = { authenticated: true, principal: 'session', isOwner: true } as const;
const origin = 'https://home.test';
const domain = 'app.example.org';
const sample = { domain, addresses: [], cnames: [], dnsRule: '', adguard: '', routes: [], policy: '', groups: ['Proxy'], managed: '', notes: [] };
function req(name = domain, stage = 'inspect', policy = '', source = origin) {
  return new Request(origin, { method: 'POST', headers: { origin: source, 'content-type': 'application/json' }, body: JSON.stringify({ domain: name, stage, policy }) });
}
const never = async () => assert.fail('unexpected rpc');
test('owner session and origin required', async () => {
  assert.equal((await handleRouteTrace(req(), { ...owner, authenticated: false }, never)).status, 401);
  assert.equal((await handleRouteTrace(req(), { ...owner, isOwner: false }, never)).status, 403);
  assert.equal((await handleRouteTrace(req(domain, 'dns', '', 'https://off.test'), owner, never)).status, 403);
});
test('only canonical hostname sent to router', async () => {
  const response = await handleRouteTrace(req('https://APP.Example.org.:443/a?token=x'), owner, async rpc => {
    assert.deepEqual(rpc.args, { domain });
    return sample;
  });
  assert.deepEqual(await response.json(), sample);
});
test('invalid inputs and protected suffixes', async () => {
  for (const name of ['127.1', 'localhost', 'a..com', 'ftp://a.com', 'https://user@test.org', '*.me']) {
    assert.equal((await handleRouteTrace(req(name), owner, never)).status, 400, name);
  }
  for (const name of ['github.io', 'co.uk', 'login.tailscale.com', 'foo.ts.net', 'id.apple.com', 'a.lan', 'https://test.com']) {
    assert.equal((await handleRouteTrace(req(name, 'dns'), owner, never)).status, 400, name);
  }
  assert.equal((await handleRouteTrace(req(domain, 'dual', 'unknown'), owner, async () => sample)).status, 400);
});
test('only requested stage applied once and read back', async () => {
  for (const stage of ['dns', 'policy', 'dual', 'remove']) {
    const policy = ['dual', 'policy'].includes(stage) ? 'Proxy' : '';
    const calls: string[] = [];
    const result = await handleRouteTrace(req(domain, stage, policy), owner, async rpc => {
      calls.push(rpc.method);
      if (rpc.method === 'inspect') return sample;
      assert.deepEqual(rpc.args, { domain, stage, policy });
      return { ok: true };
    });
    assert.equal(result.status, 200);
    assert.deepEqual(calls, policy ? ['inspect', 'apply', 'inspect'] : ['apply', 'inspect']);
  }
});
test('no replay on readback failure', async () => {
  let writes = 0;
  const result = await handleRouteTrace(req(domain, 'dns'), owner, async rpc => {
    if (rpc.method === 'inspect') throw Error('secret');
    writes++;
    return { ok: true };
  });
  assert.equal(writes, 1);
  assert.equal(result.status, 502);
  assert.doesNotMatch(await result.text(), /secret/);
});

test('isChinaDirectByRule detects default chn domestic traffic unless proxy indicators exist', () => {
  const domestic = {
    ...sample,
    domain: 'www.apple.com',
    addresses: ['203.0.113.43'],
    dnsRule: '未命中 gfwlist → 默认 chn',
    routes: ['203.0.113.43 TCP 未命中 → 直连（推断）'],
    notes: ['LAN DNS 10.23.42.1（nobody 查询）', '无同域名活跃连接'],
    dnsTopology: {
      adguard: null,
      chinaDns: {
        running: true,
        listen: '127.0.0.1:15355',
        china: ['223.5.5.5'],
        trust: ['127.0.0.1#1053'],
        mihomoDns: '127.0.0.1:1053',
        answer: { addresses: ['203.0.113.44'], cnames: [] },
      },
    },
  };
  assert.equal(isChinaDirectByRule(domestic), true);
  assert.equal(isChinaDirectByRule({ ...domestic, dnsRule: 'gfwlist: apple.com → trust' }), false);
  assert.equal(isChinaDirectByRule({ ...domestic, policy: '活跃连接：Proxy → Node' }), false);
  assert.equal(isChinaDirectByRule({ ...domestic, addresses: ['198.18.0.5'] }), false);
  assert.equal(isChinaDirectByRule({ ...domestic, routes: ['203.0.113.43 TCP 命中 1.0.0.0/8 → Mihomo（推断）'] }), false);
  assert.equal(isChinaDirectByRule({
    ...domestic,
    dnsTopology: {
      ...domestic.dnsTopology,
      chinaDns: { ...domestic.dnsTopology.chinaDns, answer: { addresses: ['198.18.0.8'], cnames: [] } },
    },
  }), false);
});

test('handleRouteTrace marks default chn domain as directRule and skips conntrack/wan probes', async () => {
  const methods: string[] = [];
  const response = await handleRouteTrace(req('www.apple.com'), owner, async rpc => {
    methods.push(`${rpc.object}.${rpc.method}`);
    if (rpc.object === 'homeops.trace' && rpc.method === 'inspect') {
      return {
        ...sample,
        domain: 'www.apple.com',
        addresses: ['203.0.113.43'],
        dnsRule: '未命中 gfwlist → 默认 chn',
        routes: ['203.0.113.43 TCP 未命中 → 直连（推断）'],
        notes: ['LAN DNS 10.23.42.1（nobody 查询）', '无同域名活跃连接'],
      };
    }
    if (rpc.object === 'luci' && rpc.method === 'getConntrackList') {
      assert.fail('domestic chn rule should skip conntrack probe');
    }
    if (rpc.object === 'network.interface' && rpc.method === 'dump') {
      assert.fail('domestic chn rule should skip WAN interface probe');
    }
    return {};
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.directRule, 'chn');
  assert.equal(data.direct, undefined);
  assert.equal(data.probe, undefined);
  assert.equal(methods.includes('luci.getConntrackList'), false);
  assert.equal(methods.includes('network.interface.dump'), false);
});
