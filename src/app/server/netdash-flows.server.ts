import { isIP } from 'node:net';
import { parse } from 'tldts';
import { z } from 'zod';

import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoMihomo } from '@/app/server/demo-appliances.server';
import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getConfiguredAdGuardClient } from '@/app/server/netdash-adguard.server';
import { getNetDashCachedResult, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';

const connection = z.object({
  id: z.string(), upload: z.number().nonnegative(), download: z.number().nonnegative(),
  chains: z.array(z.string().min(1)), rule: z.string().catch(''), rulePayload: z.string().catch(''),
  start: z.string().catch(''),
  metadata: z.object({
    host: z.string().catch(''), sourceIP: z.string(), sourcePort: z.coerce.number().catch(0),
    network: z.string().catch(''), destinationPort: z.coerce.number().catch(0),
    destinationIP: z.string().catch(''), destinationGeoIP: z.array(z.string()).catch([]),
  }),
});
const proxy = z.object({
  name: z.string(), alive: z.boolean().optional(), all: z.array(z.string()).optional(),
  type: z.string().catch(''), now: z.string().catch(''),
  history: z.array(z.object({ delay: z.number(), time: z.string() })).catch([]),
});
const connections = z.object({ memory: z.number().optional(), connections: z.array(z.unknown()).nullable() });
const proxies = z.object({ proxies: z.record(z.string(), z.unknown()) });

/** 控制器仅允许使用已配置的 OpenWrt 内网地址，密钥不进入客户端、URL、日志或缓存。 */
async function routerHost() {
  const configured = await getResolvedAppSetting('OPENWRT_ROUTER_URL');
  const url = new URL(String(configured || ''));
  if (isIP(url.hostname) !== 4 || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)
    || url.protocol !== 'http:' || url.username || url.password) throw new Error('未配置局域网控制器');
  return url.hostname;
}

const CONTROLLER_CONFIG_TTL_MS = 5 * 60_000;

async function controller() {
  if (isDemoHome()) return { host: 'gateway.invalid', get: demoMihomo };
  const { host, port, secret } = await getNetDashCachedResult(
    NETDASH_CACHE_KEYS.mihomoController,
    CONTROLLER_CONFIG_TTL_MS,
    async () => {
      const resolvedHost = await routerHost();
      const [listen, secretRes] = await executeOpenWrtUbus((_call, _state, batchCall) => batchCall([
        { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option: 'api_listen' } },
        { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option: 'api_secret' } },
      ]));
      const resolvedPort = String(listen.value).match(/:(\d{1,5})$/)?.[1];
      if (!resolvedPort || typeof secretRes.value !== 'string' || !secretRes.value) {
        throw new Error('控制器未启用');
      }
      return { host: resolvedHost, port: resolvedPort, secret: secretRes.value };
    },
  );
  const get = async (path: '/connections' | '/proxies' | '/configs' | '/providers/rules') => {
    const res = await fetch(`http://${host}:${port}${path}`, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3000),
      headers: { Authorization: `Bearer ${secret}` },
    });
    if (!res.ok) throw new Error('无法读取控制器');
    return res.json() as Promise<unknown>;
  };
  return { get, host };
}

/** 只使用本机配置的 OpenWrt 和该控制器运行中的混合端口，不接受来自请求的代理地址。 */
export async function getMihomoProbeEndpoint() {
  const { get, host } = await controller();
  const config = z.object({
    'allow-lan': z.literal(true), 'mixed-port': z.number().int().min(1).max(65535),
  }).parse(await get('/configs'));
  return { host, port: config['mixed-port'] };
}

/** 提取可合并的二级域名（eTLD+1，关闭 private domains 以便归并同域 CDN 与子服务）。 */
export function extractRootDomain(raw: string): string {
  const host = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!host || isIP(host) || host.includes(':')) return '';
  return parse(host, { allowPrivateDomains: false }).domain ?? host;
}

interface ByteCounters {
  upload: number;
  download: number;
}

let previous: { time: number; counters: Map<string, ByteCounters> } | undefined;

/** 同一个连接在相邻快照中的增量才是速率。首次出现的连接不把历史累计量当作当前吞吐。 */
interface SourceSocket { ip: string; port: number }

async function readMihomo(domain?: string, source?: SourceSocket) {
  const { get } = await controller();
  const [live, catalog] = await Promise.all([
    get('/connections').then(data => connections.parse(data)),
    getNetDashCachedResult('netdash:proxy-health', 15_000, async () => {
      const raw = proxies.parse(await get('/proxies'));
      return Object.values(raw.proxies).flatMap(item => {
        const parsed = proxy.safeParse(item);
        if (!parsed.success) return [];
        const { name, alive, all, history, type, now: selected } = parsed.data;
        const latest = history.at(-1);
        return [{ name, alive, all, selected, type, isGroup: !!all, delay: latest?.delay || null, checkedAt: Date.parse(latest?.time ?? '') || null }];
      });
    }).catch(() => null),
  ]);
  const now = Date.now();
  const elapsed = previous ? (now - previous.time) / 1000 : 0;
  const counters = new Map<string, ByteCounters>();
  const rows = (live.connections ?? []).flatMap(raw => {
    const parsed = connection.safeParse(raw);
    if (!parsed.success) return [];
    const { id, metadata, upload, download, rule, rulePayload, chains } = parsed.data;
    const host = metadata.host.toLowerCase().replace(/\.$/, '');
    if (domain && domain !== host) return [];
    if (source && (metadata.sourceIP !== source.ip || metadata.sourcePort !== source.port)) return [];
    const bytes = upload + download;
    const before = previous?.counters.get(id);
    counters.set(id, { upload, download });
    const valid = before && upload >= before.upload && download >= before.download && elapsed > 0 && elapsed < 20;
    const up = valid ? Math.round((upload - before.upload) / elapsed) : null;
    const down = valid ? Math.round((download - before.download) / elapsed) : null;
    const rate = valid ? Math.round((bytes - before.upload - before.download) / elapsed) : null;
    return [{
      id, up, down, upload, download, start: Date.parse(parsed.data.start) || null,
      network: metadata.network, port: metadata.destinationPort,
      address: isIP(metadata.destinationIP) ? metadata.destinationIP : '',
      country: metadata.destinationGeoIP.find(code => /^[a-z]{2}$/i.test(code))?.toUpperCase(),
      client: metadata.sourceIP, domain: host, rootDomain: extractRootDomain(host),
      path: [...chains].reverse(), rule: [rule, rulePayload].filter(Boolean).join(' '), bytes, rate,
    }];
  });
  if (!domain) previous = { time: now, counters };
  const used = new Set(rows.flatMap(row => row.path));
  const nodes = (catalog ?? []).filter(node => used.has(node.name))
    .map(({ name, alive, isGroup, delay, checkedAt }) => ({ name, alive, isGroup, delay, checkedAt }));
  return { rows, hasCatalog: !!catalog, nodes, catalog, memory: live.memory };
}

/** 仅为管理员的代理面板读取运行模式和规则计数。只缓存白名单投影，绝不转发控制器原始配置。 */
async function getMihomoDetails() {
  return getNetDashCachedResult(NETDASH_CACHE_KEYS.proxyDetails, 30_000, async () => {
    const { get } = await controller();
    const [mode, rules] = await Promise.all([
      get('/configs').then(raw => z.object({ mode: z.enum(['rule', 'direct', 'global']) }).parse(raw).mode)
        .catch(() => undefined),
      get('/providers/rules').then(raw => {
        const { providers } = z.object({ providers: z.record(z.string(), z.unknown()) }).parse(raw);
        return Object.entries(providers).flatMap(([name, value]) => {
          const item = z.object({ ruleCount: z.number().nonnegative(), behavior: z.string().catch('') }).safeParse(value);
          return item.success ? [{ name, ...item.data }] : [];
        });
      }).catch(() => []),
    ]);
    return { mode, rules };
  });
}

/** 在 TLS 探测连接关闭前采集精确匹配主机名的规则和节点健康数据。 */
export async function readDomainEvidence(domain: string, source?: SourceSocket) {
  const { rows, nodes } = await readMihomo(domain, source);
  return { nodes, matches: rows.map(({ client, path, rule }) => ({ client, path, rule })) };
}

/** 仅在管理员查看实时链路时采样，不启动后台轮询，不落库。 */
async function loadFlows(includeDns: boolean) {
  if ((await getNetDashConfig()).routerSource !== 'openwrt') throw new Error('未使用 OpenWrt');
  // 大盘不需要设备的 DNS 历史。设备视角按需加读，两个入口共用同一份速率快照。
  const [live, dns] = await Promise.all([
    getNetDashCachedResult(NETDASH_CACHE_KEYS.flows, 2500, async () => ({
      mihomo: await readMihomo().catch(() => null), sampledAt: Date.now(),
    })),
    includeDns ? getNetDashCachedResult('netdash:recent-dns', 2500, async () =>
      (await getConfiguredAdGuardClient())?.recentQueries() ?? null).catch(() => null) : null,
  ]);
  return { ...live, dns };
}

/** 老版链路页保持原有数据范围。 */
export async function getNetworkFlows(includeDns = false) {
  const { mihomo, sampledAt, dns } = await loadFlows(includeDns);
  if (!mihomo) return { mihomo: null, sampledAt, dns };
  const { nodes, hasCatalog } = mihomo;
  const rows = mihomo.rows.map(({ client, domain, rootDomain, path, rule, bytes, rate }) =>
    ({ client, domain, rootDomain, path, rule, bytes, rate }));
  return { mihomo: { nodes, hasCatalog, rows }, sampledAt, dns };
}

/** 与原链路页共享连接采样和差分基线，详情仅供已有的 OWNER Session 路由。 */
export async function getProxyDashboard() {
  const config = await getNetDashConfig();
  if (!config.enabledSections['nikki-panel']) throw new Error('Nikki 面板未启用');
  const { mihomo, sampledAt } = await loadFlows(false);
  if (!mihomo) throw new Error('无法读取代理连接');
  const { catalog, rows, memory } = mihomo;
  const details = await getMihomoDetails();
  const live = { sampledAt, catalog: catalog ?? [], rows, memory, ...details };
  if (!isDemoHome()) return live;

  // 演示库没有持续采集器。仅在演示时生成每条连接的各周期累计量和首屏曲线。
  const period = (days: number) => rows.map((_, i) =>
    Math.round(days * 86400 * (900 + (i * 5187) % 41000) * (.35 + .12 * Math.sin(i + days))));
  const rates = Array.from({ length: 30 }, (_, i) => {
    const at = sampledAt - (30 - i) * 4000;
    const down = details.mode === 'direct' ? 0 : Math.round(1200000 + 320000 * Math.cos(at/9000) + 180000 * Math.sin(at/2900));
    return { at, down, up: Math.round(down/9) };
  });
  return { ...live, demoHistory: { rates, periods: { '24h': period(1), '7d': period(7), '30d': period(30), '90d': period(90) } } };
}

export type NetworkFlows = Awaited<ReturnType<typeof getNetworkFlows>>;
export type NetworkFlow = NonNullable<NetworkFlows['mihomo']>['rows'][number];

/** 令牌只能读取统计，不暴露浏览记录、设备地址及代理节点。 */
export async function getFlowSummary() {
  const { mihomo, dns, sampledAt } = await getNetworkFlows(true);
  return {
    sampledAt,
    connections: mihomo?.rows.length ?? null,
    clients: mihomo ? new Set(mihomo.rows.map(row => row.client).filter(Boolean)).size : null,
    activeGroups: mihomo?.hasCatalog ? mihomo.nodes.filter(node => node.isGroup).length : null,
    recentDnsQueries: dns?.length ?? null,
  };
}
