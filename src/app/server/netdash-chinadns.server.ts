import { isIP } from 'node:net';
import { parse as parseDomain } from 'tldts';
import { z } from 'zod';

import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getConfiguredAdGuardClient } from '@/app/server/netdash-adguard.server';
import { getNetDashSwrCachedResult, invalidateNetDashCache, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import type { AuthContext } from '@/app/server/auth/guard.server';
import type { OpenWrtUbusCall } from '@/app/server/netdash-openwrt.server';

const UPSTREAM = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:#(\d{1,5}))?$/;

function isValidUpstream(value: string): boolean {
  const match = UPSTREAM.exec(value);
  if (!match) return false;
  for (const octet of match.slice(1, 5)) {
    if (Number(octet) > 255) return false;
  }
  if (match[5] !== undefined) {
    const port = Number(match[5]);
    if (port < 1 || port > 65535) return false;
  }
  return true;
}

const upstream = z.string().trim().min(1).max(64).refine(isValidUpstream, '请输入 IPv4 或 IPv4#端口');

const configure = z.strictObject({
  action: z.literal('configure'),
  chinaDns: z.array(upstream).min(1).max(4),
  trustDns: z.array(upstream).min(1).max(4),
  timeoutSec: z.int().min(1).max(10),
  cache: z.int().min(0).max(65536),
  cacheStale: z.int().min(0).max(604800),
});

const restart = z.strictObject({ action: z.literal('restart') });
const actionSchema = z.discriminatedUnion('action', [configure, restart]);

const statusSchema = z.object({
  running: z.boolean(),
  pid: z.int().nullable(),
  version: z.string(),
  listen: z.string(),
  defaultTag: z.string(),
  chinaDns: z.array(z.string()),
  trustDns: z.array(z.string()),
  gfwlistFile: z.string(),
  gfwlistCount: z.int(),
  timeoutSec: z.int(),
  cache: z.int(),
  cacheStale: z.int(),
});

export type ChinaDnsStatus = z.infer<typeof statusSchema>;

function failure(status: number, error: string) {
  return Response.json({ error }, { status });
}

export async function readChinaDnsStatus(call: OpenWrtUbusCall): Promise<ChinaDnsStatus> {
  const read = () => call({ object: 'homeops.chinadns', method: 'status' });
  let result = await read();
  // 旧版路由器的状态查询也持有独占锁。仅重试读取，避免同时打开多个大盘时误报故障。
  for (const delay of [150, 300]) {
    if (result.error !== 'busy') break;
    await new Promise(resolve => setTimeout(resolve, delay));
    result = await read();
  }
  if (typeof result.error === 'string' && result.error) throw new Error(result.error);
  const parsed = statusSchema.safeParse(result);
  if (!parsed.success) throw new Error('路由器 ChinaDNS-NG 状态格式错误');
  return parsed.data;
}

const CHINADNS_CACHE_TTL_MS = 15_000;

/** 供大盘异常检测、AI 诊断与 GET 路由共用的带缓存 ChinaDNS-NG 状态源（15s SWR，避免路由器频繁 spawn shell）。 */
export async function getNetDashChinaDnsSource(): Promise<{
  ok: boolean;
  disabled?: boolean;
  data: ChinaDnsStatus | null;
  error: string | null;
}> {
  const password = await getResolvedAppSetting('OPENWRT_ROUTER_PASSWORD');
  if (!password) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashSwrCachedResult(NETDASH_CACHE_KEYS.chinadns, CHINADNS_CACHE_TTL_MS, 45_000, async () => {
    try {
      const status = await executeOpenWrtUbus((call) => readChinaDnsStatus(call));
      return { ok: true, disabled: false, data: status, error: null };
    } catch (error) {
      return {
        ok: false,
        disabled: false,
        data: null,
        error: error instanceof Error ? error.message : 'ChinaDNS-NG 状态读取失败',
      };
    }
  });
}

export async function handleChinaDns(
  request: Request,
  session: Pick<AuthContext, 'authenticated' | 'principal' | 'isOwner'>,
  call: OpenWrtUbusCall,
  options?: { useCache?: boolean },
): Promise<Response> {
  if (!session.authenticated || session.principal !== 'session') return failure(401, '请先登录');
  if (!session.isOwner) return failure(403, '仅管理员可操作');

  const write = request.method === 'POST';
  let action: z.infer<typeof actionSchema> | null = null;
  if (write) {
    const headers = request.headers;
    const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? new URL(request.url).host;
    const protocol = headers.get('x-forwarded-proto') ?? new URL(request.url).protocol.slice(0, -1);
    if (headers.get('origin') !== `${protocol}://${host}`) return failure(403, '仅允许同源请求');
    if (headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure(415, '请使用 application/json');
    }
    const body = actionSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return failure(400, '请检查上游格式、超时与缓存参数');
    action = body.data;
  }

  try {
    if (action) {
      if (action.action === 'configure') {
        const result = await call({
          object: 'homeops.chinadns',
          method: 'configure',
          args: {
            chinaDns: action.chinaDns,
            trustDns: action.trustDns,
            timeoutSec: action.timeoutSec,
            cache: action.cache,
            cacheStale: action.cacheStale,
          },
        });
        if (typeof result.error === 'string' && result.error) return failure(502, result.error);
        if (result.ok !== true) return failure(502, '路由器未能保存 ChinaDNS-NG 配置');
      } else {
        const result = await call({ object: 'homeops.chinadns', method: 'restart' });
        if (typeof result.error === 'string' && result.error) return failure(502, result.error);
        if (result.ok !== true) return failure(502, '路由器未能重启 ChinaDNS-NG');
      }
      invalidateNetDashCache(NETDASH_CACHE_KEYS.chinadns, NETDASH_CACHE_KEYS.aggregate);
    }
    const status = !write && options?.useCache
      ? await getNetDashSwrCachedResult(NETDASH_CACHE_KEYS.chinadns, CHINADNS_CACHE_TTL_MS, 45_000, async () => {
        const data = await readChinaDnsStatus(call);
        return { ok: true, disabled: false, data, error: null as string | null };
      }).then((res) => {
        if (!res.ok || !res.data) throw new Error(res.error ?? 'OpenWrt ChinaDNS-NG 服务不可用');
        return res.data;
      })
      : await readChinaDnsStatus(call);
    return Response.json({ status }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Error && 'ubusCode' in error && error.ubusCode === 6) {
      return failure(502, 'OpenWrt 未授权 ChinaDNS-NG，请检查 homeops-chinadns 权限');
    }
    console.error('读取或修改 ChinaDNS-NG 失败:', error);
    return failure(502, 'OpenWrt ChinaDNS-NG 服务不可用');
  }
}

export const chinaDnsConfigureInputSchema = z.object({
  chinaDns: z.array(upstream).min(1, '请填写 1–4 个国内 DNS').max(4, '国内 DNS 最多 4 个'),
  trustDns: z.array(upstream).min(1, '请填写 1–4 个代理域名上游').max(4, '代理域名上游最多 4 个'),
  timeoutSec: z.number().int().min(1, '超时时间需为 1–10 秒').max(10, '超时时间需为 1–10 秒'),
  cache: z.number().int().min(0, '缓存容量需为 0–65536').max(65536, '缓存容量需为 0–65536'),
  cacheStale: z.number().int().min(0, '缓存过期需为 0–604800 秒').max(604800, '缓存过期需为 0–604800 秒'),
});

export interface ChinaDnsManagedDomain {
  domain: string;
  uciSection: string;
  linkedPolicy: string | null;
}

export interface ChinaDnsOverview {
  status: ChinaDnsStatus;
  managedDomains: ChinaDnsManagedDomain[];
  managedDomainsError: string | null;
  sampledAt: number;
}

export interface ChinaDnsDomainCheck {
  domain: string;
  dnsRule: string;
  matchedGfwEntry: string | null;
  inGfwlist: boolean;
  managed: string;
  adguard: string;
  addresses: string[];
  policy: string;
  notes: string[];
}

const PROTECTED_DOMAIN_SUFFIX_PATTERN =
  /(^|\.)(lan|local|localdomain|localhost|home|internal|intranet|lxc|arpa|onion|invalid|test|corp|private|ts\.net|co\.uk|com\.cn|com\.au|co\.jp)$/;
const PROTECTED_VENDOR_DOMAIN_PATTERN =
  /(^|\.)(tailscale|apple|icloud|cdn-apple|apple-dns|apple-cloudkit|icloud-content|mzstatic|aaplimg|me\.com|mac\.com)(\.|$)/;

/** 从域名或 URL 中提取规范化小写主机名，不接受 IP、空白或带凭据的地址。 */
export function normalizeChinaDnsDomain(raw: string): string | null {
  const text = raw.trim();
  if (!text || /[\s\\]/.test(text) || /^(?:https?:\/\/)?[/?#]/i.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const name = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.username || url.password || isIP(name) || !name.includes('.') || name.length > 253) return null;
    if (!/\.[a-z]{2,63}$/.test(name)) return null;
    if (!name.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    return name;
  } catch {
    return null;
  }
}

/** 校验域名是否允许写入 ChinaDNS-NG 托管分流列表（与路由器 homeops.route 保护清单一致）。 */
export function isWritableChinaDnsDomain(domain: string): boolean {
  const info = parseDomain(domain, { allowPrivateDomains: true });
  if (!info.domain || !(info.isIcann || info.isPrivate)) return false;
  if (PROTECTED_DOMAIN_SUFFIX_PATTERN.test(domain)) return false;
  if (PROTECTED_VENDOR_DOMAIN_PATTERN.test(domain)) return false;
  return true;
}

const ROUTE_ERROR_MESSAGES: Record<string, string> = {
  busy: '路由器分流锁正被占用，请稍后重试',
  'invalid-or-protected': '该域名无效或属于受保护域名（内网/Apple/Tailscale/公共后缀），禁止写入',
  'pending-uci': '路由器存在未提交的 Nikki UCI 变更，请先处理后再写入',
  'nikki-rules-disabled': '路由器未启用 Nikki 规则模块，无法托管分流域名',
  'direct-exception': '该域名或其父域存在显式直连例外保护，禁止加入代理分流',
  'dns-config': '路由器 ChinaDNS-NG 配置未指向标准 gfwlist 文件，已中止写入',
  'dns-conflict': '路由器中已存在冲突的非 HomeOps 托管 DNS 条目',
  'dns-drift': '检测到 gfwlist 与 UCI 托管记录不一致，请刷新核对后再试',
  'dns-add': '写入 gfwlist 失败，原配置未生效',
  'dns-remove': '从 gfwlist 移除域名失败，原配置未生效',
  'dns-write': '发布 gfwlist 失败，路由器已尝试回滚至变更前状态',
  'dns-reload': '重启 ChinaDNS-NG 验证端口失败，路由器已尝试回滚至变更前状态',
  'concurrent-change': '检测到配置被其他进程并发修改，已安全取消，请刷新重试',
  'preflight-timeout': '路由器前置校验耗时过长，已取消写入',
  'rollback-failed': '写入失败且路由器自动回滚未确认，请立即刷新状态并检查 ChinaDNS-NG 是否运行',
};

const CHINADNS_ERROR_MESSAGES: Record<string, string> = {
  busy: '路由器 ChinaDNS-NG 正忙，请稍后重试',
  missing_config: '路由器缺少 /etc/chinadns-ng/chinadns-ng.conf 配置文件',
  invalid_upstream: '上游 DNS 地址格式无效，仅支持 IPv4 或 IPv4#端口',
  invalid_config: 'ChinaDNS-NG 参数校验未通过，未修改配置',
  restart_failed: 'ChinaDNS-NG 重启失败，路由器已自动回滚至修改前配置',
  not_running: '重启后未检测到 ChinaDNS-NG 进程，路由器已自动回滚至修改前配置',
  persist_failed: '配置文件写入失败，原配置未被覆盖',
};

function mapChinaDnsUbusError(code: string, fallback: string): string {
  return CHINADNS_ERROR_MESSAGES[code] ?? ROUTE_ERROR_MESSAGES[code] ?? fallback;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 读取 OpenWrt UCI 中由 HomeOps 托管的 ChinaDNS-NG 分流域名及关联 Mihomo 策略。 */
export async function readChinaDnsManagedDomains(call: OpenWrtUbusCall): Promise<ChinaDnsManagedDomain[]> {
  const result = await call({
    object: 'uci',
    method: 'get',
    args: { config: 'nikki' },
  });
  const values = asRecord(result.values);
  const policyByDomain = new Map<string, string>();
  const dnsEntries: Array<{ domain: string; uciSection: string }> = [];

  for (const [sectionKey, rawSection] of Object.entries(values)) {
    const row = asRecord(rawSection);
    const type = typeof row['.type'] === 'string' ? row['.type'] : '';
    const owner = typeof row.owner === 'string' ? row.owner : '';
    const matcher = typeof row.matcher === 'string' ? row.matcher.trim().toLowerCase() : '';
    if (owner !== 'homeops' || !matcher) continue;

    if (type === 'rule' && String(row.enabled ?? '1') !== '0' && typeof row.node === 'string' && row.node.trim()) {
      policyByDomain.set(matcher, row.node.trim());
    } else if (type === 'homeops_dns') {
      dnsEntries.push({ domain: matcher, uciSection: sectionKey });
    }
  }

  return dnsEntries
    .map((entry) => ({
      domain: entry.domain,
      uciSection: entry.uciSection,
      linkedPolicy: policyByDomain.get(entry.domain) ?? null,
    }))
    .sort((left, right) => left.domain.localeCompare(right.domain));
}

/** 读取 ChinaDNS-NG 完整运行状态与托管分流域名列表（托管列表读取失败不阻断状态返回）。 */
export async function readChinaDnsOverview(call: OpenWrtUbusCall): Promise<ChinaDnsOverview> {
  const [status, managedResult] = await Promise.all([
    readChinaDnsStatus(call),
    readChinaDnsManagedDomains(call)
      .then((domains) => ({ domains, error: null as string | null }))
      .catch((error: unknown) => {
        const ubusCode = (error as { ubusCode?: number } | null)?.ubusCode;
        return {
          domains: [] as ChinaDnsManagedDomain[],
          error: ubusCode === 6
            ? '路由器未授权读取 Nikki UCI 托管记录，暂无法列出自定义分流域名'
            : '读取托管分流域名列表失败',
        };
      }),
  ]);
  return {
    status,
    managedDomains: managedResult.domains,
    managedDomainsError: managedResult.error,
    sampledAt: Date.now(),
  };
}

/** 更新 ChinaDNS-NG 上游、超时和缓存配置（返回变更前快照与最新回读状态）。 */
export async function configureChinaDns(
  call: OpenWrtUbusCall,
  input: z.infer<typeof chinaDnsConfigureInputSchema>,
): Promise<{ overview: ChinaDnsOverview; previous: ChinaDnsStatus | null }> {
  const parsed = chinaDnsConfigureInputSchema.parse(input);
  const previous = await readChinaDnsStatus(call).catch(() => null);

  const result = await call({
    object: 'homeops.chinadns',
    method: 'configure',
    args: {
      chinaDns: parsed.chinaDns,
      trustDns: parsed.trustDns,
      timeoutSec: parsed.timeoutSec,
      cache: parsed.cache,
      cacheStale: parsed.cacheStale,
    },
    timeoutMs: 15_000,
  });
  if (typeof result.error === 'string' && result.error) {
    throw new Error(mapChinaDnsUbusError(result.error, `保存 ChinaDNS-NG 配置失败：${result.error}`));
  }
  if (result.ok !== true) {
    throw new Error('路由器未能保存 ChinaDNS-NG 配置');
  }

  invalidateNetDashCache(NETDASH_CACHE_KEYS.chinadns, NETDASH_CACHE_KEYS.aggregate);
  const overview = await readChinaDnsOverview(call);
  return { overview, previous };
}

/** 重启 ChinaDNS-NG 服务并回读最新状态。 */
export async function restartChinaDns(call: OpenWrtUbusCall): Promise<{ overview: ChinaDnsOverview }> {
  const result = await call({
    object: 'homeops.chinadns',
    method: 'restart',
    timeoutMs: 15_000,
  });
  if (typeof result.error === 'string' && result.error) {
    throw new Error(mapChinaDnsUbusError(result.error, `重启 ChinaDNS-NG 失败：${result.error}`));
  }
  if (result.ok !== true) {
    throw new Error('路由器未能重启 ChinaDNS-NG');
  }
  invalidateNetDashCache(NETDASH_CACHE_KEYS.chinadns, NETDASH_CACHE_KEYS.aggregate);
  const overview = await readChinaDnsOverview(call);
  return { overview };
}

/** 通过 OpenWrt homeops.trace 实时核验域名在 ChinaDNS-NG 中的分流命中情况。 */
export async function checkChinaDnsDomain(
  call: OpenWrtUbusCall,
  rawDomain: string,
): Promise<ChinaDnsDomainCheck> {
  const domain = normalizeChinaDnsDomain(rawDomain);
  if (!domain) throw new Error('请输入有效域名或 HTTP(S) 网址');

  const raw = await call({
    object: 'homeops.trace',
    method: 'inspect',
    args: { domain },
    timeoutMs: 15_000,
  });
  if (typeof raw.error === 'string' && raw.error) {
    throw new Error(raw.error);
  }
  const dnsRule = typeof raw.dnsRule === 'string' ? raw.dnsRule : '未确认';
  const match = /^gfwlist:\s+(\S+)\s+→\s+trust$/.exec(dnsRule);
  return {
    domain: typeof raw.domain === 'string' ? raw.domain : domain,
    dnsRule,
    matchedGfwEntry: match ? match[1] : null,
    inGfwlist: Boolean(match),
    managed: typeof raw.managed === 'string' ? raw.managed : '',
    adguard: typeof raw.adguard === 'string' ? raw.adguard : '未确认',
    addresses: Array.isArray(raw.addresses) ? raw.addresses.filter((v): v is string => typeof v === 'string') : [],
    policy: typeof raw.policy === 'string' ? raw.policy : '未确认',
    notes: Array.isArray(raw.notes) ? raw.notes.filter((v): v is string => typeof v === 'string') : [],
  };
}

/** 向 ChinaDNS-NG 托管分流列表添加或移除域名（经 homeops.route 原子写入、重启与失败自动回滚）。 */
export async function manageChinaDnsDomain(
  call: OpenWrtUbusCall,
  rawDomain: string,
  operation: 'add' | 'remove',
): Promise<{
  domain: string;
  operation: 'add' | 'remove';
  linkedPolicy: string | null;
  overview: ChinaDnsOverview;
}> {
  const domain = normalizeChinaDnsDomain(rawDomain);
  if (!domain) throw new Error('请输入有效域名或 HTTP(S) 网址');
  if (!isWritableChinaDnsDomain(domain)) {
    throw new Error('仅允许操作完整公网域名，公共后缀、内网域与受保护系统域名禁止写入');
  }

  let linkedPolicy: string | null = null;
  if (operation === 'remove') {
    const existing = await readChinaDnsManagedDomains(call).catch(() => []);
    const target = existing.find((item) => item.domain === domain);
    if (!target) {
      throw new Error(`域名 ${domain} 不在 HomeOps 托管分流列表中（内置 gfwlist 域名请通过配置核对）`);
    }
    linkedPolicy = target.linkedPolicy;
  }

  const result = await call({
    object: 'homeops.route',
    method: 'apply',
    args: {
      domain,
      stage: operation === 'add' ? 'dns' : 'remove',
      policy: '',
    },
    timeoutMs: 30_000,
  });

  if (typeof result.error === 'string' && result.error) {
    throw new Error(mapChinaDnsUbusError(result.error, `更新分流域名失败：${result.error}`));
  }
  if (result.ok !== true) {
    throw new Error('路由器未确认分流域名变更，请刷新核对当前状态');
  }

  if (result.unchanged !== true) {
    const adg = await getConfiguredAdGuardClient().catch(() => null);
    if (adg) await adg.clearCache();
  }

  invalidateNetDashCache(NETDASH_CACHE_KEYS.chinadns, NETDASH_CACHE_KEYS.flows, NETDASH_CACHE_KEYS.aggregate);
  const overview = await readChinaDnsOverview(call);
  return { domain, operation, linkedPolicy, overview };
}
