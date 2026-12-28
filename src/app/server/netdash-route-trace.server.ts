import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { connect } from 'node:tls';
import { promisify } from 'node:util';
import { parse } from 'tldts';
import { z } from 'zod';

import { isDemoHome } from '@/app/server/smart-home/private-site';
import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getConfiguredAdGuardClient } from '@/app/server/netdash-adguard.server';
import { invalidateNetDashCache, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { readChinaDnsStatus } from '@/app/server/netdash-chinadns.server';
import { getMihomoProbeEndpoint, readDomainEvidence } from '@/app/server/netdash-flows.server';
import { isPrivateIpv4 } from '@/app/server/netdash-gateway.validation';

import type { Socket } from 'node:net';
import type { AuthContext } from '@/app/server/auth/guard.server';
import type { OpenWrtUbusCall } from '@/app/server/netdash-openwrt.server';

const input = z.strictObject({
  domain: z.string().min(1).max(4096),
  stage: z.enum(['inspect', 'dns', 'policy', 'dual', 'remove']),
  policy: z.string().max(128).regex(/^[^,\p{Cc}]*$/u).default(''),
});
const list = z.array(z.string());
const trace = z.object({
  domain: z.string(), addresses: list, cnames: list, dnsRule: z.string(),
  adguard: z.string(), routes: list, policy: z.string(), groups: list,
  managed: z.string(), notes: list,
});

function hostname(raw: string) {
  const text = raw.trim();
  if (!text || /[\s\\]/.test(text) || /^(?:https?:\/\/)?[/?#]/i.test(text)) return;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const name = url.hostname.replace(/\.$/, '');
    if (url.username || url.password || isIP(name) || !name.includes('.') || name.length > 253) return;
    if (name.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return name;
  } catch { return; }
}

function writable(name: string) {
  const info = parse(name, { allowPrivateDomains: true });
  if (!info.domain || !(info.isIcann || info.isPrivate)) return false;
  return !/(^|\.)(ts\.net|tailscale\.(com|io)|apple\.com(\.cn)?|icloud\.com(\.cn)?|cdn-apple\.com|arpa)$/.test(name);
}

// 从配置动态提取 OpenWrt 局域网地址作为默认 DNS 核验目标。
async function resolveRouterIp(): Promise<string> {
  try {
    const raw = await getResolvedAppSetting('OPENWRT_ROUTER_URL');
    const url = new URL(typeof raw === 'string' && raw.trim() ? raw.trim() : '');
    if (isIP(url.hostname) === 4) return url.hostname;
  } catch {
    // 无有效 IPv4 地址时跳过补查
  }
  return '';
}

/** 仅向配置的路由器内网入口或 NG 本机监听端点查询，排除 nslookup 的服务器地址。 */
async function queryDnsA(call: OpenWrtUbusCall, domain: string, listen: string) {
  const resA = await call({
    object: 'file', method: 'exec', timeoutMs: 5000,
    args: { command: '/usr/bin/nslookup', params: ['-type=A', '-timeout=2', domain, listen] },
  });
  if (resA.code !== 0 || typeof resA.stdout !== 'string') return null;
  const [server, ...answer] = resA.stdout.split(/\r?\n\r?\n/);
  // BusyBox 错误的端口写法可能退回 53，必须核对实际应答端点。
  if (server.match(/^Address:\s+(\S+)/m)?.[1] !== listen) return null;
  const addresses = new Set<string>();
  const cnames = new Set<string>();
  for (const line of answer.join('\n').split(/\r?\n/)) {
    const ip = line.match(/^Address:\s+(\S+)/)?.[1];
    if (ip && isIP(ip) === 4) addresses.add(ip);
    const cname = line.match(/canonical name = ([\w.-]+)$/)?.[1];
    if (cname) cnames.add(cname);
  }
  return { addresses: [...addresses], cnames: [...cnames] };
}

/** 独立直查运行中的 NG，并核验 IPv6 AAAA 泄漏风险。 */
async function queryChinaDns(call: OpenWrtUbusCall, domain: string, listen: string) {
  if (!/^127\.0\.0\.1:\d{1,5}$/.test(listen)) return null;
  const [answer, resAAAA] = await Promise.all([
    queryDnsA(call, domain, listen),
    call({
      object: 'file', method: 'exec', timeoutMs: 3000,
      args: { command: '/usr/bin/nslookup', params: ['-type=AAAA', '-timeout=2', domain, listen] },
    }).catch(() => ({ code: 1, stdout: '' })),
  ]);
  if (!answer) return null;
  const ipv6Addresses = new Set<string>();
  if (resAAAA.code === 0 && typeof resAAAA.stdout === 'string') {
    const [, ...aaaaAnswer] = resAAAA.stdout.split(/\r?\n\r?\n/);
    for (const line of aaaaAnswer.join('\n').split(/\r?\n/)) {
      const ip = line.match(/^Address:\s+(\S+)/)?.[1];
      if (ip && isIP(ip) === 6) ipv6Addresses.add(ip);
    }
  }
  if (!answer.addresses.length && !ipv6Addresses.size) return null;
  return { ...answer, ...(ipv6Addresses.size ? { ipv6Addresses: [...ipv6Addresses] } : {}) };
}

async function readDnsTopology(call: OpenWrtUbusCall, snapshot: z.infer<typeof trace>, since: number, until: number) {
  const { domain } = snapshot;
  const [ng, client, resolverIp, listener, enabled] = await Promise.all([
    readChinaDnsStatus(call).catch(() => null),
    getConfiguredAdGuardClient().catch(() => null),
    resolveRouterIp(),
    ...['dns_listen', 'dns_enabled'].map(option => call({
      object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option },
    }).then(data => String(data.value)).catch(() => '')),
  ] as const);
  const port = enabled === '1' && /^(?:\[::\]|0\.0\.0\.0|127\.0\.0\.1):\d+$/.test(listener)
    ? listener.split(':').at(-1) : undefined;
  const mihomoDns = port && ng?.trustDns.includes(`127.0.0.1#${port}`) ? `127.0.0.1:${port}` : null;
  // homeops.trace 无法核实 nobody 的 DNS 豁免时会跳过入口查询。独立补查必须有 ADG 日志佐证。
  const shouldRetry = !snapshot.addresses.length && !!client && isPrivateIpv4(resolverIp);
  const retryStart = Date.now();
  const [entry, answer] = await Promise.all([
    shouldRetry ? queryDnsA(call, domain, `${resolverIp}:53`).catch(() => null) : null,
    ng?.running ? queryChinaDns(call, domain, ng.listen).catch(() => null) : null,
  ]);
  const chinaDns = ng && {
    answer,
    running: ng.running, listen: ng.listen, china: ng.chinaDns, trust: ng.trustDns, mihomoDns,
  };
  const adguard = client ? await client.getTraceEvidence(
    domain, resolverIp, shouldRetry ? retryStart : since, shouldRetry ? Date.now() : until, ng?.listen,
    entry?.addresses,
  ).catch(() => null) : null;
  if (shouldRetry) {
    snapshot.notes = snapshot.notes.filter(note => !note.startsWith('LAN DNS '));
    if (entry?.addresses.length && adguard?.observed) {
      snapshot.addresses = entry.addresses;
      snapshot.cnames = entry.cnames;
      snapshot.notes.push(`LAN DNS ${resolverIp}（补查已核对 AdGuard Home 应答）`);
    } else {
      snapshot.notes.push(entry?.addresses.length ? 'LAN DNS 补查未匹配到 AdGuard Home 应答' : 'LAN DNS 补查未取得 IPv4 地址');
    }
  }
  return { adguard, chinaDns };
}

export type RouteTraceResult = z.infer<typeof trace> & {
  evidence?: Awaited<ReturnType<typeof readDomainEvidence>>;
  dnsTopology?: Awaited<ReturnType<typeof readDnsTopology>>;
  direct?: { address: string; wan: string; tlsMs: number; viaTun?: boolean; wanAddress?: string };
  directRule?: 'chn';
  probe?: { attempts: number; reason: string };
  proxyProbe?: 'mixed';
  writeMeta?: { unchanged: boolean; adguardCacheCleared: boolean };
};

const CHINA_DEFAULT_RULE = '未命中 gfwlist → 默认 chn';

/** 未命中 gfwlist 默认走 chn 且未出现 Fake-IP、Mihomo 路由或活跃连接时，按规则直接判定为国内直连。 */
export function isChinaDirectByRule(result: RouteTraceResult): boolean {
  if (result.policy.startsWith('活跃连接：')) return false;
  if (result.dnsRule !== CHINA_DEFAULT_RULE) return false;
  const ngAddresses = result.dnsTopology?.chinaDns?.answer?.addresses ?? [];
  if ([...result.addresses, ...ngAddresses].some(ip => isIP(ip) === 4 && ip.startsWith('198.18.'))) return false;
  if (result.routes.some(route => route.includes('→ Mihomo'))) return false;
  return true;
}

export interface TraceProgress {
  domain: string;
  phase: 'router' | 'dns' | 'proxy' | 'mixed' | 'tls' | 'wan';
  addresses?: string[];
  groups?: string[];
  attempts?: number;
}

export type TraceEvent = { progress: TraceProgress } | { result: RouteTraceResult } | { error: string };
type Report = (phase: TraceProgress['phase'], attempts?: number) => void;

// 直连探测仅接受两端 DNS 都返回的公网 IPv4，固定连接该 IP，禁止二次解析。
const excluded = new BlockList();
for (const subnet of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
]) {
  const [address, prefix] = subnet.split('/');
  excluded.addSubnet(address, Number(prefix));
}

const wanInterface = z.object({
  interface: z.literal('wan'), up: z.literal(true), l3_device: z.string().min(1),
  route: z.array(z.object({ target: z.string(), mask: z.number() })),
  'ipv4-address': z.array(z.object({ address: z.string() })).optional(),
});

/** 固定已核验的 IP 和 SNI。握手后保持连接，供 OpenWrt 按同一五元组取证。 */
async function openProbe(address: string, domain: string) {
  const started = Date.now();
  const socket = connect({ host: address, port: 443, servername: domain });
  const deadline = setTimeout(() => socket.destroy(new Error('TLS timeout')), 5500);
  try {
    await once(socket, 'secureConnect');
    socket.on('error', () => socket.destroy());
    const { localAddress, localPort } = socket;
    if (!socket.authorized || !localAddress || !localPort) throw new Error('无法核对 TLS 连接');
    return { socket, localAddress, localPort, address, tlsMs: Date.now() - started };
  } catch (error) {
    socket.destroy();
    throw error;
  } finally {
    clearTimeout(deadline);
  }
}

type Probe = Awaited<ReturnType<typeof openProbe>>;

const runFile = promisify(execFile);

function decodeProcIpv4(hexIpPort: string): { ip: string; port: number } | null {
  const [hexIp, hexPort] = hexIpPort.split(':');
  if (!hexIp || hexIp.length !== 8 || !hexPort) return null;
  const port = Number.parseInt(hexPort, 16);
  if (!Number.isFinite(port)) return null;
  const b0 = Number.parseInt(hexIp.slice(6, 8), 16);
  const b1 = Number.parseInt(hexIp.slice(4, 6), 16);
  const b2 = Number.parseInt(hexIp.slice(2, 4), 16);
  const b3 = Number.parseInt(hexIp.slice(0, 2), 16);
  return { ip: `${b0}.${b1}.${b2}.${b3}`, port };
}

/** 识别本机 TUN 重建的外层 TCP 连接：macOS 读 netstat，Linux/容器读 /proc/net/tcp。 */
async function readProbeSockets(addresses: string[]) {
  if (process.platform === 'linux') {
    try {
      const text = await readFile('/proc/net/tcp', 'utf8');
      const targetIps = new Set(addresses);
      return text.split('\n').slice(1).flatMap((line) => {
        const cols = line.trim().split(/\s+/);
        if (cols.length < 4 || cols[3] !== '01') return [];
        const local = decodeProcIpv4(cols[1]);
        const remote = decodeProcIpv4(cols[2]);
        if (!local || !remote || remote.port !== 443 || !targetIps.has(remote.ip)) return [];
        return [{
          local: `${local.ip}.${local.port}`,
          remote: `${remote.ip}.${remote.port}`,
          state: 'ESTABLISHED',
          ip: local.ip,
          port: local.port,
        }];
      });
    } catch {
      return null;
    }
  }
  if (process.platform !== 'darwin') return null;
  try {
    const { stdout } = await runFile('/usr/sbin/netstat', ['-anW', '-p', 'tcp', '-f', 'inet'], {
      timeout: 1400, maxBuffer: 4 * 1024 * 1024,
    });
    if (!stdout.includes('tcp4')) return null;
    const destinations = new Set(addresses.map(ip => ip + '.443'));
    return stdout.split('\n').flatMap(line => {
      const [type, , , local, remote, state] = line.trim().split(/\s+/);
      if (type !== 'tcp4' || !destinations.has(remote)) return [];
      const dot = local.lastIndexOf('.');
      return [{ local, remote, state, ip: local.slice(0, dot), port: Number(local.slice(dot + 1)) }];
    });
  } catch {
    return null;
  }
}

type Sockets = Awaited<ReturnType<typeof readProbeSockets>>;

/** 只认本机新增、与探测同目标、同时建立且随探测关闭的唯一外层连接。 */
async function tunnelEndpoint(probe: Probe, before: Sockets) {
  if (!before || !probe.localAddress.startsWith('198.18.')) return;
  const current = await readProbeSockets([probe.address]);
  const established = current?.filter(row => row.state === 'ESTABLISHED') ?? [];
  if (!established.some(row => row.ip === probe.localAddress && row.port === probe.localPort)) return;
  const localIps = new Set(Object.values(networkInterfaces()).flatMap(items =>
    (items ?? []).filter(item => !item.internal && item.family === 'IPv4').map(item => item.address)));
  const candidates = established.filter(row =>
    localIps.has(row.ip) && !row.ip.startsWith('198.18.') &&
    !before.some(old => old.remote === row.remote && old.local === row.local));
  if (candidates.length === 1) return candidates[0];
}

async function findLiveProbe(call: OpenWrtUbusCall, probes: Probe[], before: Sockets) {
  // 部分固件的连接表晚于握手更新，第一次没找到时保持同一批套接字再读一次。
  for (let i = 0; i < 2; i++) {
    if (i) await delay(220);
    const connections = await call({ object: 'luci', method: 'getConntrackList', timeoutMs: 4500 });
    const rows = connections.result;
    if (!Array.isArray(rows)) continue;
    for (const probe of probes) {
      const matches = (ip: string, port: number) => rows.some(row =>
        row?.layer4 === 'tcp' && row.src === ip && Number(row.sport) === port
        && row.dst === probe.address && Number(row.dport) === 443 && String(row.mark) === '0' && row.bytes > 0);
      if (matches(probe.localAddress, probe.localPort)) return { ...probe, viaTun: false };
      const outer = await tunnelEndpoint(probe, before);
      if (!outer || !matches(outer.ip, outer.port) || probe.socket.destroyed) continue;
      probe.socket.destroy();
      for (const wait of [80, 240, 480]) {
        await delay(wait);
        const after = await readProbeSockets([probe.address]);
        if (!after) break;
        if (!after.some(row => row.local === outer.local && row.state === 'ESTABLISHED')) {
          return { ...probe, viaTun: true };
        }
      }
    }
  }
}

/** 只把有效 TLS、未标记的同一连接及在线 WAN 默认路由同时成立的探测显示为直连。 */
async function observeDirect(result: RouteTraceResult, call: OpenWrtUbusCall, inspect: () => Promise<RouteTraceResult>, report: Report) {
  if (!result.notes.includes('无同域名活跃连接') || !writable(result.domain)) return;
  const addresses = result.dnsTopology?.chinaDns?.answer?.addresses.filter(ip =>
    isIP(ip) === 4 && !excluded.check(ip) && result.addresses.includes(ip) &&
    result.routes.includes(`${ip} TCP 未命中 → 直连（推断）`));
  if (!addresses?.length) return;

  const probe = { attempts: 0, reason: '' };
  result.probe = probe;
  const before = await readProbeSockets(addresses.slice(0, 4));
  // 多个 CDN 地址分批错峰尝试。第一个地址快速成功时不发第二次握手。
  for (let index = 0; index < Math.min(4, addresses.length); index += 2) {
    const opened: Probe[] = [];
    let done = false;
    const jobs = addresses.slice(index, index + 2).map(async (address, i) => {
      if (i) await delay(420);
      if (done || opened.length) return;
      probe.attempts++;
      report('tls', probe.attempts);
      const connection = await openProbe(address, result.domain);
      if (done) connection.socket.destroy();
      else opened.push(connection);
    });
    try {
      await Promise.any(jobs);
      if (!opened.length) continue;
      report('wan', probe.attempts);
      const [matched, interfaces, current] = await Promise.all([
        findLiveProbe(call, opened, before),
        call({ object: 'network.interface', method: 'dump', timeoutMs: 4500 }),
        inspect(),
      ]);
      if (current.policy.startsWith('活跃连接：')) {
        result.policy = current.policy;
        result.evidence = current.evidence;
        result.groups = current.groups;
        result.notes = result.notes.filter(note => note !== '无同域名活跃连接');
        delete result.probe;
        return;
      }
      if (!current.notes.includes('无同域名活跃连接')) {
        probe.reason = '未能回读 Mihomo 连接，无法排除代理路径';
        continue;
      }
      if (!matched) {
        probe.reason = 'TLS 握手成功，但 OpenWrt 未匹配到同一条未标记的连接';
        continue;
      }
      const links: unknown[] = Array.isArray(interfaces.interface) ? interfaces.interface : [];
      const link = links.map(item => wanInterface.safeParse(item).data)
        .find(item => item?.route.some(route => route.target === '0.0.0.0' && route.mask === 0));
      if (!link) {
        probe.reason = '连接已匹配，但没有读到在线 WAN 的默认路由';
        continue;
      }
      result.direct = {
        address: matched.address, wan: link.l3_device, tlsMs: matched.tlsMs, viaTun: matched.viaTun,
        wanAddress: link['ipv4-address']?.find(item => isIP(item.address) === 4)?.address,
      };
      probe.reason = '';
      return;
    } catch {
      if (opened.length) probe.reason = '握手成功，未能从 OpenWrt 完整读取连接或路由';
      else if (!probe.reason) probe.reason = '候选地址均未完成有效的 TLS 握手';
    } finally {
      done = true;
      for (const { socket } of opened) socket.destroy();
    }
  }
}

/** 本地 TUN 可能占用相同的 Fake-IP 网段。通过主路由的混合端口验证该 Fake-IP 的实际规则链。 */
async function verifyMihomoRoute(first: RouteTraceResult, fakeIp: string) {
  const endpoint = await getMihomoProbeEndpoint();
  const target = fakeIp + ':443';
  const request = httpRequest({
    ...endpoint, method: 'CONNECT', path: target, headers: { Host: target }, agent: false,
    signal: AbortSignal.timeout(6000),
  });
  try {
    const tunnel = new Promise<Socket>((resolve, reject) => {
      request.on('error', reject);
      request.once('connect', (response, socket) => {
        if (response.statusCode === 200) return resolve(socket);
        socket.destroy();
        reject(new Error('路由器未接受探测'));
      });
      request.once('response', response => {
        response.destroy();
        reject(new Error('混合端口不可用'));
      });
    });
    request.end();
    const socket = await tunnel;
    try {
      if (!socket.localAddress || !socket.localPort) return;
      const source = { ip: socket.localAddress, port: socket.localPort };
      const tls = connect({ socket, servername: first.domain });
      tls.on('error', () => tls.destroy());
      try {
        for (const wait of [100, 480]) {
          await delay(wait);
          const evidence = await readDomainEvidence(first.domain, source);
          const path = evidence.matches.find(item => item.path.length)?.path;
          if (!path) continue;
          first.evidence = evidence;
          first.proxyProbe = 'mixed';
          first.policy = '活跃连接：' + path.join(' → ');
          first.notes = first.notes.filter(note => note !== '无同域名活跃连接' && !note.startsWith('仅匹配域名规则'));
          first.notes.push('通过 OpenWrt 的 Mihomo 混合端口主动验证 Fake-IP，按域名、源 IP 和端口匹配。仅代表本次探测。');
          return;
        }
      } finally {
        tls.destroy();
      }
    } finally {
      socket.destroy();
    }
  } finally {
    request.destroy();
  }
}

/** 没有防火墙路由证据时，仅对 ADG 和 NG 共同返回的 Fake-IP 做混合端口核验。 */
async function observeSharedFakeIp(result: RouteTraceResult, report: Report) {
  if (!result.notes.includes('无同域名活跃连接') || !writable(result.domain)) return;
  const { adguard, chinaDns } = result.dnsTopology ?? {};
  if (!adguard?.observed || !chinaDns?.mihomoDns) return;
  const shared = result.addresses.find(ip => isIP(ip) === 4 && ip.startsWith('198.18.') &&
    chinaDns.answer?.addresses.includes(ip));
  if (!shared) return;
  report('mixed');
  await verifyMihomoRoute(result, shared).catch(() => undefined);
  if (!result.proxyProbe) result.notes.push('已尝试混合端口 TLS 预连接，但未取得匹配的控制器连接');
}

/** 只向本网络 smartproxy 命中的固定 Fake-IP 段建立 TLS，不发送网页请求。 */
async function observeConnection(first: RouteTraceResult, inspect: () => Promise<RouteTraceResult>, report: Report) {
  if (!first.notes.includes('无同域名活跃连接') || !writable(first.domain)) return first;
  const host = first.addresses.find(ip => isIP(ip) === 4 && ip.startsWith('198.18.') &&
    first.routes.includes(`${ip} TCP 命中 198.18.0.0/16 → Mihomo（推断）`));
  if (!host) return first;

  report('proxy');
  const socket = connect({ host, port: 443, servername: first.domain });
  const deadline = setTimeout(() => socket.destroy(), 6000);
  socket.on('error', () => socket.destroy());
  try {
    for (const wait of [80, 700]) {
      await delay(wait);
      const next = await inspect();
      if (next.policy.startsWith('活跃连接：')) {
        next.notes.push('服务器已尝试 TLS 预连接，连接列表按域名聚合，无法区分来源设备');
        return next;
      }
      if (socket.destroyed) break;
    }
  } catch {
    first.notes.push('TLS 探测期间回读失败，保留首次查询结果');
  } finally {
    clearTimeout(deadline);
    socket.destroy();
  }

  report('mixed');
  await verifyMihomoRoute(first, host).catch(() => undefined);
  if (!first.proxyProbe) first.notes.push('已尝试 TLS 预连接，但未取得匹配的控制器连接');
  return first;
}

const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function handleRouteTrace(
  request: Request,
  session: Pick<AuthContext, 'authenticated' | 'principal' | 'isOwner'>,
  call: OpenWrtUbusCall,
) {
  if (!session.authenticated || session.principal !== 'session') return fail(401, '请先登录');
  if (!session.isOwner) return fail(403, '仅管理员可操作');
  const h = request.headers;
  const url = new URL(request.url);
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? url.host;
  const proto = h.get('x-forwarded-proto') ?? url.protocol.slice(0, -1);
  if (h.get('origin') !== `${proto}://${host}`) return fail(403, '仅允许同源请求');
  if (h.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail(415, '请使用 JSON');
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return fail(400, '请检查域名与操作参数');
  const { stage, policy } = body.data;
  const domain = hostname(body.data.domain);
  if (!domain) return fail(400, '请输入有效域名或 HTTP(S) 地址');
  if (stage !== 'inspect' && (domain !== body.data.domain || !writable(domain))) {
    return fail(400, '只允许写入查询后的完整公网域名，公共后缀与受保护域名除外');
  }
  const needsGroup = stage === 'dual' || stage === 'policy';
  if (needsGroup !== Boolean(policy)) return fail(400, '请检查策略组');
  async function inspect(): Promise<RouteTraceResult> {
    const raw = await call({ object: 'homeops.trace', method: 'inspect', args: { domain }, timeoutMs: 15000 });
    const result: RouteTraceResult = trace.parse(raw);
    if (result.domain !== domain) throw new Error('domain mismatch');
    if (isDemoHome()) return { ...result, dnsTopology: raw.dnsTopology, direct: raw.direct, evidence: raw.evidence } as RouteTraceResult;
    if (result.policy.startsWith('活跃连接：')) {
      result.evidence = await readDomainEvidence(result.domain).catch(() => undefined);
    }
    return result;
  }
  const inspectRoute = async (emit?: (event: TraceEvent) => void) => {
    const since = Date.now();
    emit?.({ progress: { domain, phase: 'router' } });
    const snapshot = await inspect();
    if (isDemoHome()) return snapshot;
    const report: Report = (phase, attempts) => emit?.({ progress: {
      domain: snapshot.domain, phase, attempts, addresses: snapshot.addresses, groups: snapshot.groups,
    } });
    report('dns');
    const dns = snapshot.notes.some(note => note.startsWith('LAN DNS '))
      ? readDnsTopology(call, snapshot, since, Date.now()).catch(() => undefined) : undefined;
    const observed = snapshot.routes.length ? await observeConnection(snapshot, inspect, report) : snapshot;
    observed.dnsTopology = await dns;
    if (!snapshot.routes.length) await observeSharedFakeIp(observed, report);
    if (isChinaDirectByRule(observed)) {
      observed.directRule = 'chn';
    } else {
      await observeDirect(observed, call, inspect, report);
    }
    return observed;
  };

  // 只读追踪可订阅实测进度。规则写入仍然单次执行，始终以常规 JSON 响应确认。
  if (stage === 'inspect' && h.get('accept') === 'application/x-ndjson') {
    const encoder = new TextEncoder();
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        function emit(event: TraceEvent) {
          if (!closed) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        }
        try {
          emit({ result: await inspectRoute(emit) });
        } catch {
          emit({ error: '无法读取 OpenWrt 链路，请检查路由服务' });
        } finally {
          if (!closed) controller.close();
        }
      },
      cancel() { closed = true; },
    });
    return new Response(stream, { headers: {
      'Content-Type': 'application/x-ndjson', 'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no',
    } });
  }

  let sent = false;
  let unchanged = false;
  let adguardCacheCleared = false;
  try {
    if (needsGroup && !(await inspect()).groups.includes(policy)) return fail(400, '策略组不存在，请重新查询');
    if (stage !== 'inspect') {
      sent = true;
      const result = await call({ object: 'homeops.route', method: 'apply', args: { domain, stage, policy }, timeoutMs: 30000 });
      if (result.ok !== true || result.error) return fail(409, '路由器未确认写入，请检查已有规则冲突或服务状态后重新查询');
      unchanged = result.unchanged === true;
      // 涉及 ChinaDNS-NG gfwlist 变更时，先清 AdGuard Home 缓存再回读，避免入口仍命中旧公网 IP 缓存。
      if (!unchanged && stage !== 'policy') {
        const adg = await getConfiguredAdGuardClient().catch(() => null);
        if (adg) adguardCacheCleared = await adg.clearCache();
      }
    }
    const observed = await inspectRoute();
    if (sent) {
      observed.writeMeta = { unchanged, adguardCacheCleared };
      invalidateNetDashCache(NETDASH_CACHE_KEYS.flows, NETDASH_CACHE_KEYS.aggregate);
    }
    return Response.json(observed, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return fail(502, sent ? '操作结果未确认，请先重新查询，不要重复提交' : '无法读取 OpenWrt 链路，请检查路由服务');
  }
}
