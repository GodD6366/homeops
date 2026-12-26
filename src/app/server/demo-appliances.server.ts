import { getRepositories } from '@/app/server/repositories';
import { isDemoHome } from '@/app/server/smart-home/private-site';

import type { RouteTraceResult } from '@/app/server/netdash-route-trace.server';
import type { OpenWrtUbusRequest } from '@/app/server/netdash-openwrt.server';
import type { JsonValue } from '@/app/server/repositories/types';
import type { DemoNetwork } from '@/app/server/demo-network.server';

type Fields = Record<string, unknown>;
type Sections = Record<string, Fields>;
const KEY = 'demo-appliances-v1';
const nodes = ['东京 01', '新加坡 02', '法兰克福 03', '洛杉矶 04'];
const domains = ['media.example.org', 'docs.example.net', 'files.example.com', 'music.example.org',
  'photos.example.net', 'shop.example.com', 'video.example.org', 'sync.example.net', 'news.example.com'];
const text = (v: unknown) => typeof v === 'string' ? v : '';
const fields = (v: unknown): Fields => v && typeof v === 'object' ? v as Fields : {};
function section(type: string, values: Fields): Fields { return { '.type': type, ...values }; }

function defaults(net: DemoNetwork) {
  const uci: Record<string, Sections> = {
    network: {
      wan: section('interface', { proto: 'dhcp', device: 'eth0', peerdns: '1' }),
      lan: section('interface', { proto: 'static', device: 'br-lan', ipaddr: '192.0.2.1', netmask: '255.255.255.0' }),
    },
    dhcp: {
      resolver: section('dnsmasq', { domain: 'home.arpa', rebind_protection: '1' }),
      lan: section('dhcp', { interface: 'lan', start: '10', limit: '190', leasetime: '12h', ignore: '0' }),
      ...Object.fromEntries(net.nikki.devices.slice(0, 5).map(({ mac, ip }, i) =>
        ['host' + i, section('host', { name: 'demo-' + i, mac, ip })])),
    },
    firewall: {
      defaults: section('defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }),
      ...Object.fromEntries(['lan', 'wan', 'guest', 'iot'].map(name =>
        [name, section('zone', { name, network: [name], input: name === 'lan' ? 'ACCEPT' : 'REJECT',
          forward: 'REJECT', output: 'ACCEPT', masq: name === 'wan' ? '1' : '0' })])),
      internet: section('forwarding', { src: 'lan', dest: 'wan' }),
      guests: section('forwarding', { src: 'guest', dest: 'wan' }),
      home: section('forwarding', { src: 'lan', dest: 'iot' }),
      dns: section('rule', { name: 'Guest DNS', src: 'guest', proto: ['tcp','udp'], dest_port: '53', target: 'ACCEPT' }),
      isolation: section('rule', { name: 'IoT isolation', src: 'iot', dest: 'lan', target: 'DROP', proto: 'all' }),
      web: section('redirect', { name: 'Demo HTTPS', src: 'wan', dest: 'lan', proto: 'tcp', src_dport: '8443',
        dest_ip: '192.0.2.10', dest_port: '443', target: 'DNAT', enabled: '0' }),
    },
    nikki: {
      config: section('nikki', { enabled: '1', profile: 'file:demo.yaml' }),
      mixin: section('mixin', { mode: 'rule', log_level: 'info', rule: '1', rule_provider: '1', api_listen: '127.0.0.1:9090' }),
      example: section('subscription', { name: '演示节点', url: 'https://nodes.example.org/demo.yaml',
        used: '18 GB', total: '100 GB', available: '82 GB', prefer: 'local' }),
      proxy: section('proxy', { enabled: '1' }),
      list: section('lan_access_control', { enabled: '1', dns: '1', proxy: '1', mac: net.nikki.devices.map(d => d.mac) }),
      fallback: section('lan_access_control', { enabled: '1', dns: '1', proxy: '1', ip: ['192.0.2.0/24'] }),
      media: section('homeops_dns', { owner: 'homeops', matcher: domains[0] }),
      mediaRoute: section('rule', { owner: 'homeops', matcher: domains[0], type: 'DOMAIN', node: '影音', enabled: '1' }),
    },
  };
  return {
    uci, rollback: null as typeof uci | null, expires: 0, limits: {} as Sections,
    config: { mode: 'rule', 'log-level': 'info', 'mixed-port': 7890, 'allow-lan': true, ipv6: true },
    groups: { '自动选择': nodes[0], '影音': nodes[1], '办公': nodes[2], '全球加速': nodes[3] } as Record<string,string>,
    china: net.chinadns,
    protection: true, until: 0,
    dns: { upstream_dns: ['192.0.2.2:53', '192.0.2.3:53'], upstream_mode: 'load_balance',
      bootstrap_dns: ['192.0.2.2'], fallback_dns: [], cache_enabled: true, cache_size: 4194304,
      upstream_timeout: 10, blocking_mode: 'default' },
    filters: { enabled: true, interval: 24, user_rules: ['||ads.example.org^'],
      filters: [{ id: 1, name: 'Demo Filter', url: 'https://filters.example.org/demo.txt',
        enabled: true, rules_count: 12100, last_updated: new Date().toISOString() }] as Fields[],
      whitelist_filters: [] as Fields[] },
    clients: net.nikki.devices.slice(0,3).map(d => ({ name: d.name, ids: [d.ip], use_global_settings: true }) as Fields),
  };
}

type State = ReturnType<typeof defaults>;
async function load() {
  if (!isDemoHome()) throw new Error('仅供隔离演示库使用');
  const repo = getRepositories().appConfig;
  const [raw, saved] = await Promise.all([repo.getJson('demo-network'), repo.getJson(KEY)]);
  if (!raw) throw new Error('请先初始化演示网络');
  const net = raw as unknown as DemoNetwork;
  const state = saved ? saved as unknown as State : defaults(net);
  if (state.expires && state.expires <= Date.now() && state.rollback) {
    state.uci = state.rollback;
    state.rollback = null;
    state.expires = 0;
  }
  if (state.until && state.until <= Date.now()) { state.protection = true; state.until = 0; }
  return { net, state };
}

// 所有修改串行写入独立演示库。只读轮询不会覆盖并发的配置变更。
let writes = Promise.resolve();
export async function withAppliances<T>(write: boolean, run: (state: State, net: DemoNetwork) => T): Promise<T> {
  const task = writes.then(async () => {
    const { net, state } = await load();
    const result = run(state, net);
    if (write) await getRepositories().appConfig.upsertJson(KEY, state as unknown as JsonValue);
    return result;
  });
  if (write) writes = task.then(() => undefined, () => undefined);
  return task;
}

function uciCall(state: State, method: string, args: Fields): Fields {
  const config = text(args.config);
  const rows = Object.hasOwn(state.uci, config) ? state.uci[config] : {};
  const id = text(args.section);
  const row = Object.hasOwn(rows, id) ? rows[id] : {};
  const option = text(args.option);
  if (method === 'get') {
    if (option) return { value: row[option] };
    if (id) return { values: row };
    const values = Object.entries(rows).flatMap(([key, value], i) =>
      args.type && value['.type'] !== args.type ? [] : [[key, { ...value, '.name': key, '.index': i }]]);
    return { values: Object.fromEntries(values) };
  }
  if (method === 'changes') return { changes: {} };
  if (method === 'rollback' || method === 'revert' || method === 'confirm') {
    if (state.rollback && method !== 'confirm') state.uci = state.rollback;
    state.rollback = null;
    state.expires = 0;
    return {};
  }
  if (method === 'apply') { state.expires = Date.now() + 1000 * Number(args.timeout || 90); return {}; }
  if (method === 'commit') return {};
  if (config !== 'nikki') state.rollback ??= structuredClone(state.uci);
  if (method === 'add') {
    const key = 'cfg' + crypto.randomUUID().slice(0,6);
    rows[key] = section(text(args.type), fields(args.values));
    return { section: key };
  }
  if (method === 'set' && Object.hasOwn(rows, id)) rows[id] = { ...row, ...fields(args.values) };
  if (method === 'delete') {
    if (option) delete row[option];
    else delete rows[id];
  }
  return {};
}

function rpc({ object, method, args = {} }: OpenWrtUbusRequest, s: State, net: DemoNetwork): Fields {
  if (object === 'uci') return uciCall(s, method, args);
  if (object === 'system' && method === 'board') return { hostname: 'demo-gateway', model: 'HomeOps Virtual Router',
    release: { distribution: 'OpenWrt', version: '25.12 Demo', target: 'x86/64' } };
  if (object === 'system' && method === 'info') return { uptime: 215000, localtime: Math.floor(Date.now()/1000), memory: { total: 2147483648, free: 995000000 } };
  if (object === 'network.interface') return { interface: ['lan','wan'].map(name => ({
    interface: name, up: true, uptime: 215000, proto: s.uci.network[name].proto, device: s.uci.network[name].device,
    l3_device: s.uci.network[name].device, 'ipv4-address': [{ address: name === 'wan' ? '198.51.100.2' : s.uci.network.lan.ipaddr, mask: 24 }],
    'dns-server': ['192.0.2.2'], route: name === 'wan' ? [{ target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1' }] : [],
  })) };
  if (object === 'luci-rpc') return { dhcp_leases: net.nikki.devices.map(d =>
    ({ macaddr: d.mac, hostname: d.name, ipaddr: d.ip, expires: 3600 })) };
  if (object === 'tailscale') return method === 'get_settings' ? { advertise_routes: ['192.0.2.0/24'] }
    : { status: 'running', ipv4: '100.64.0.2', version: 'demo', peers: [{ online: true, linkadress: '198.51.100.5:41641' }] };
  if (object === 'luci.nikki') return method === 'version' ? { app: 'Demo', core: 'Demo' } : { success: true };
  if (object === 'file' && method === 'exec' && args.command === '/usr/bin/mihomo') {
    return { code: 0, stdout: 'Demo · 配置预检模拟通过', stderr: '' };
  }
  if (object === 'file' && method === 'list') return { entries: [{ name: 'demo.yaml', type: 'file', size: 14320 }] };
  if (object === 'homeops.upload') {
    if (method === 'configure') {
      const { mac, ...policy } = args;
      if (Object.values(policy).some(Boolean)) s.limits[text(mac)] = policy;
      else delete s.limits[text(mac)];
    }
    return { policies: s.limits };
  }
  if (object === 'homeops.chinadns') {
    if (method === 'configure') Object.assign(s.china, args);
    return { ...s.china, ok: true };
  }
  const domain = text(args.domain);
  const rules = s.uci.nikki;
  if (object === 'homeops.route') {
    for (const [key, rule] of Object.entries(rules)) {
      if (rule.owner === 'homeops' && domain === rule.matcher && (args.stage === 'remove' ||
        (rule['.type'] === 'rule' ? args.policy : args.stage !== 'policy'))) delete rules[key];
    }
    const id = crypto.randomUUID().slice(0, 6);
    if (args.stage === 'dns' || args.stage === 'dual') rules['dns'+id] = section('homeops_dns', { matcher: domain, owner: 'homeops' });
    if (args.policy) rules['rule'+id] = section('rule', { matcher: domain, owner: 'homeops', type: 'DOMAIN', node: args.policy, enabled: '1' });
    return { ok: true };
  }
  if (object === 'homeops.trace') {
    return demoTrace(domain, s, net);
  }
  if (object === 'rc' || object.startsWith('network.interface.') || method === 'reboot') return { result: true };
  throw new Error('未模拟的路由器调用 ' + object + '.' + method);
}

// 同时提供 DNS 和出口两段证据，直接回放合成数据，禁止触发系统 DNS、TLS 或代理探测。
function demoTrace(domain: string, s: State, net: DemoNetwork): RouteTraceResult {
  const active = Object.values(s.uci.nikki).filter(r => r.matcher === domain && r.enabled !== '0');
  const managedDns = active.some(r => r['.type'] === 'homeops_dns');
  const policy = text(active.find(r => r.node)?.node);
  const groups = Object.keys(s.groups);
  const index = domains.indexOf(domain);
  const preset = index >= 0 && index % 3 !== 2 ? groups[index % groups.length]
    : /(^|\.)(google|youtube|openai)\.com$/.test(domain) ? '全球加速' : '';
  const dns = managedDns || !!preset;
  const selected = s.config.mode === 'global' ? '全球加速' : policy || preset;
  const group = s.config.mode !== 'direct' && Object.hasOwn(s.groups,selected) ? selected : '';
  const exit = s.groups[group];
  const address = '203.0.113.' + (10 + Math.max(0,index));
  const path = [group,exit];
  const client = net.nikki.devices[Math.floor(Math.max(0,index)/3)]?.ip || '192.0.2.10';
  return {
    domain, addresses: [address], cnames: [], adguard: 'NOERROR',
    dnsRule: dns ? 'gfwlist: ' + domain + ' → trust' : '未命中 gfwlist → 默认 chn',
    routes: [address + (group ? ' → Mihomo' : ' → WAN')], groups,
    policy: group ? '活跃连接：' + path.join(' → ') : 'DIRECT',
    managed: policy && managedDns ? 'dual' : policy ? 'policy' : managedDns ? 'dns' : '',
    notes: ['Demo · 模拟解析与路由，未发起外部探测'],
    dnsTopology: {
      adguard: { address: '192.0.2.1:53', observed: true, cached: false, defaultToNg: true, forwardedToNg: true },
      chinaDns: { running: s.china.running, listen: s.china.listen, china: s.china.chinaDns, trust: s.china.trustDns,
        mihomoDns: null, answer: { addresses: [address], cnames: [] } },
    },
    ...(group ? { evidence: {
      matches: [{ client, path, rule: 'DOMAIN ' + domain }],
      nodes: path.map((name,i) => ({ name, alive: true, isGroup: i === 0,
        delay: i ? 24 + nodes.indexOf(exit) * 31 : null, checkedAt: Date.now() })),
    } } : { direct: { address, wan: 'wan', wanAddress: '198.51.100.2', tlsMs: 16 } }),
  };
}

export function demoUbus(req: OpenWrtUbusRequest) {
  return withAppliances(['add','set','delete','configure','commit','apply','rollback','revert','confirm'].includes(req.method),
    (state, net) => rpc(req, state, net));
}

export function hostFor(i: number) { return domains[i % domains.length]; }

export function demoMihomo(path: string, options: { method?: string; body?: unknown } = {}) {
  const url = new URL(path, 'http://demo.invalid');
  const [kind, target, action] = url.pathname.slice(1).split('/').map(decodeURIComponent);
  const write = !!options.method && options.method !== 'GET';
  return withAppliances(write, (s, net): Fields => {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const groups = Object.keys(s.groups);
    const body = fields(options.body);
    if (kind === 'version') return { version: 'Demo', meta: true };
    if (kind === 'configs') {
      if (write) {
        if (body.mode) s.config.mode = text(body.mode);
        if (body['log-level']) s.config['log-level'] = text(body['log-level']);
      }
      return s.config;
    }
    if (kind === 'connections') {
      const tick = Math.floor(now / 1000) % 3600;
      const access = s.uci.nikki.list;
      const allowed = new Set(Array.isArray(access.mac) ? access.mac.map(mac => text(mac).toLowerCase()) : []);
      const all = s.uci.nikki.fallback.proxy === '1';
      return { memory: 88342528, connections: net.nikki.devices.flatMap((d, i) =>
        Array.from({ length: 3 }, (_, n) => {
          const k = i * 3 + n;
          const rule = Object.values(s.uci.nikki).find(r => r['.type'] === 'rule' && r.enabled !== '0' && r.matcher === hostFor(k));
          const group = rule && Object.hasOwn(s.groups, text(rule.node)) ? text(rule.node) : groups[k % groups.length];
          const bypass = !all && (access.enabled !== '1' || !allowed.has(d.mac.toLowerCase()));
          const direct = bypass || s.config.mode === 'direct' || (s.config.mode === 'rule' && (rule ? rule.node === 'DIRECT' : k % 3 === 2));
          const rate = 900 + (k * 5187) % 41000;
          const elapsed = 60 + k * 11 + tick;
          const volume = Math.round(rate * (elapsed + 6 * Math.sin(elapsed / 9)));
          return { id: 'demo-' + k, upload: Math.floor(volume / 9), download: volume,
            start: new Date(now - elapsed * 1000).toISOString(), rule: 'RuleSet', rulePayload: direct ? '本地服务' : group,
            chains: direct ? ['DIRECT'] : [s.groups[group], group],
            metadata: { host: hostFor(k), sourceIP: d.ip, sourcePort: 45000 + k, network: k % 4 ? 'tcp' : 'udp',
              destinationPort: 443, destinationIP: '203.0.113.' + (10 + k % 200),
              destinationGeoIP: [direct ? 'CN' : ['JP','SG','DE','US'][nodes.indexOf(s.groups[group])]] } };
        })) };
    }
    const delays = Object.fromEntries(nodes.map((name, i) => [name, 24 + 31*i + Math.floor(now / 5000) % 7]));
    if (action === 'delay') return kind === 'group' ? delays : { delay: delays[target] ?? 12 };
    if (kind === 'proxies' || kind === 'group') {
      if (write && Object.hasOwn(s.groups,target)) s.groups[target] = nodes.includes(text(body.name)) ? text(body.name) : nodes[0];
      const selectors = groups.map(name => ({ name, type: 'Selector', now: s.groups[name], all: nodes, alive: true, history: [] }));
      const catalog = [...selectors, ...nodes.map(name => ({ name, type: 'Shadowsocks', alive: true, udp: true,
        history: [{ time: iso, delay: delays[name] }] }))];
      if (target) return catalog.find(n => n.name === target) ?? {};
      return kind === 'group' ? { proxies: selectors } : { proxies: Object.fromEntries(catalog.map(n => [n.name, n])) };
    }
    if (kind === 'rules') return { rules: domains.map((payload,i) => ({ type: 'Domain', payload,
      proxy: i % 3 === 2 ? 'DIRECT' : groups[i % groups.length] })) };
    if (kind === 'providers') return { providers: target === 'rules'
      ? Object.fromEntries([...groups, '本地服务'].map((name,i) => [name, { name, type: 'Rule', behavior: 'Domain', ruleCount: 325 + i * 90, updatedAt: iso }]))
      : { Demo: { name: 'Demo', type: 'Proxy', vehicleType: 'File', updatedAt: iso, proxies: nodes.map(name => ({ name, alive: true })) } } };
    throw new Error('未模拟的代理接口');
  });
}
