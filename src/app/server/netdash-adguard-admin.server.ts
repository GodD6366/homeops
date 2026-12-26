import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import axios, { AxiosError, type AxiosInstance } from 'axios';
import { z } from 'zod';

import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoAdGuardHttp } from '@/app/server/demo-adguard.server';
import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { invalidateNetDashCache, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import type { AdGuardStatus } from '@/app/server/netdash-adguard.server';

const adguardAdminHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });
const adguardAdminHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8, rejectUnauthorized: false });
const adminClientCache = new Map<string, AxiosInstance>();

export const ADGUARD_UPSTREAM_MODES = ['load_balance', 'parallel', 'fastest_addr'] as const;
export type AdGuardUpstreamMode = (typeof ADGUARD_UPSTREAM_MODES)[number];

export const ADGUARD_FILTER_INTERVALS = [0, 1, 12, 24, 72, 168] as const;

export const ADGUARD_QUERYLOG_STATUSES = [
  'all',
  'filtered',
  'blocked',
  'blocked_safebrowsing',
  'blocked_parental',
  'whitelisted',
  'rewritten',
  'safe_search',
  'processed',
] as const;
export type AdGuardQueryLogStatusFilter = (typeof ADGUARD_QUERYLOG_STATUSES)[number];

export interface AdGuardUpstreamSettings {
  upstreamDns: string[];
  upstreamMode: AdGuardUpstreamMode;
  bootstrapDns: string[];
  fallbackDns: string[];
  upstreamTimeout: number;
  cacheEnabled: boolean;
  cacheSize: number;
  cacheTtlMin: number;
  cacheTtlMax: number;
  cacheOptimistic: boolean;
  dnssecEnabled: boolean;
  blockingMode: string;
  protectionDisabledUntil: string | null;
}

export interface AdGuardFilterItem {
  id: number;
  name: string;
  url: string;
  enabled: boolean;
  rulesCount: number;
  lastUpdated: string | null;
  whitelist: boolean;
}

export interface AdGuardFilteringDetail {
  enabled: boolean;
  interval: number;
  filters: AdGuardFilterItem[];
  whitelistFilters: AdGuardFilterItem[];
  userRules: string[];
}

export interface AdGuardClientItem {
  name: string;
  ids: string[];
  useGlobalSettings: boolean;
  filteringEnabled: boolean;
  parentalEnabled: boolean;
  safebrowsingEnabled: boolean;
  useGlobalBlockedServices: boolean;
  blockedServices: string[];
  upstreams: string[];
  ignoreQuerylog: boolean;
  ignoreStatistics: boolean;
  tags: string[];
}

export interface AdGuardAutoClientItem {
  ip: string;
  name: string;
  source: string;
}

export interface AdGuardClientsOverview {
  clients: AdGuardClientItem[];
  autoClients: AdGuardAutoClientItem[];
  supportedTags: string[];
}

export interface AdGuardQueryLogConfig {
  enabled: boolean;
  intervalMs: number;
  anonymizeClientIp: boolean;
}

export interface AdGuardQueryLogItem {
  time: string;
  domain: string;
  type: string;
  client: string;
  clientName: string | null;
  status: string;
  reason: string;
  rules: string[];
  upstream: string;
  cached: boolean;
  elapsedMs: number;
  answerSummary: string;
}

export interface AdGuardQueryLogPage {
  items: AdGuardQueryLogItem[];
  oldest: string | null;
}

export interface AdGuardCheckHostResult {
  domain: string;
  reason: string;
  rule: string | null;
  rules: string[];
  filterId: number | null;
  serviceName: string | null;
  cname: string | null;
  ipAddresses: string[];
}

export interface AdGuardUpstreamTestItem {
  server: string;
  ok: boolean;
  message: string;
}

export interface AdGuardUpstreamTestResult {
  ok: boolean;
  results: AdGuardUpstreamTestItem[];
}

export interface AdGuardSettingsSnapshot {
  status: AdGuardStatus | null;
  dnsConfig: AdGuardUpstreamSettings | null;
  filtering: AdGuardFilteringDetail | null;
  clients: AdGuardClientsOverview | null;
  queryLogConfig: AdGuardQueryLogConfig | null;
  warnings: string[];
  sampledAt: number;
}

const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const MAC_PATTERN = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
const CLIENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isValidHostPort(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (isIP(trimmed)) return true;
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end <= 1) return false;
    const ip = trimmed.slice(1, end);
    if (isIP(ip) !== 6) return false;
    const rest = trimmed.slice(end + 1);
    if (!rest) return true;
    if (!rest.startsWith(':')) return false;
    const port = Number(rest.slice(1));
    return /^\d{1,5}$/.test(rest.slice(1)) && port >= 1 && port <= 65535;
  }
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx > 0 && trimmed.indexOf(':') === colonIdx) {
    const host = trimmed.slice(0, colonIdx);
    const portText = trimmed.slice(colonIdx + 1);
    const port = Number(portText);
    if (!/^\d{1,5}$/.test(portText) || port < 1 || port > 65535) return false;
    return isIP(host) === 4 || isValidHostname(host);
  }
  return isValidHostname(trimmed);
}

export function isValidHostname(raw: string): boolean {
  const host = raw.trim().replace(/\.$/, '');
  if (!host || host.length > 253 || !host.includes('.') || isIP(host)) return false;
  return host.split('.').every((label) => DOMAIN_LABEL_PATTERN.test(label));
}

/** 校验单条 AdGuard Home 上游 DNS 规则（支持注释、域名分流语法、IP/端口、DoH/DoT/DoQ/SDNS）。 */
export function isValidAdGuardUpstreamLine(raw: string): boolean {
  const line = raw.trim();
  if (!line || line.length > 512 || CONTROL_CHAR_PATTERN.test(line)) return false;
  if (line.startsWith('#')) return true;

  let target = line;
  if (line.startsWith('[/')) {
    const closeIdx = line.indexOf('/]');
    if (closeIdx < 2) return false;
    target = line.slice(closeIdx + 2).trim();
    if (!target || target === '#') return target === '#';
  }

  if (target === '#') return true;
  if (/^(?:https|tls|quic|h3|tcp|udp|sdns):\/\//i.test(target)) {
    if (target.toLowerCase().startsWith('sdns://')) {
      return target.length > 10 && !/\s/.test(target);
    }
    try {
      const parsed = new URL(target);
      return Boolean(parsed.hostname) && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  }
  return isValidHostPort(target);
}

/** Bootstrap DNS 只接受纯 IP 或 IP:端口。 */
export function isValidBootstrapDns(raw: string): boolean {
  const line = raw.trim();
  if (!line || line.length > 128 || CONTROL_CHAR_PATTERN.test(line)) return false;
  if (isIP(line)) return true;
  if (line.startsWith('[')) {
    const end = line.indexOf(']');
    if (end <= 1) return false;
    const ip = line.slice(1, end);
    const rest = line.slice(end + 1);
    if (isIP(ip) !== 6) return false;
    if (!rest) return true;
    return rest.startsWith(':') && /^\d{1,5}$/.test(rest.slice(1)) && Number(rest.slice(1)) >= 1 && Number(rest.slice(1)) <= 65535;
  }
  const parts = line.split(':');
  if (parts.length !== 2) return false;
  const port = Number(parts[1]);
  return isIP(parts[0]) === 4 && /^\d{1,5}$/.test(parts[1]) && port >= 1 && port <= 65535;
}

/** 校验远程订阅 URL（仅允许无凭据的 http/https，禁止本地文件路径）。 */
export function isValidFilterUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 1024 || CONTROL_CHAR_PATTERN.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && Boolean(parsed.hostname)
      && !parsed.username
      && !parsed.password;
  } catch {
    return false;
  }
}

/** 校验客户端标识符（IPv4/IPv6、CIDR、MAC 或 ClientID）。 */
export function isValidClientIdentifier(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 128 || CONTROL_CHAR_PATTERN.test(value)) return false;
  if (isIP(value)) return true;
  if (MAC_PATTERN.test(value)) return true;
  if (value.includes('/')) {
    const [ip, prefixText] = value.split('/');
    const version = isIP(ip);
    if (!version || !/^\d{1,3}$/.test(prefixText)) return false;
    const prefix = Number(prefixText);
    return version === 4 ? prefix >= 0 && prefix <= 32 : prefix >= 0 && prefix <= 128;
  }
  return CLIENT_ID_PATTERN.test(value);
}

export function normalizeCheckHostDomain(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text) || CONTROL_CHAR_PATTERN.test(text)) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.username || url.password || !isValidHostname(host)) return null;
    return host;
  } catch {
    return null;
  }
}

export const adGuardProtectionInputSchema = z.object({
  enabled: z.boolean(),
  /** 仅在 enabled=false 时生效：暂停毫秒数（5/15/30/60 分钟等，不传表示永久暂停）。 */
  durationMs: z.number().int().min(60_000).max(24 * 60 * 60_000).optional(),
});

export const adGuardDnsConfigInputSchema = z.object({
  upstreamDns: z.array(z.string().trim().min(1).max(512)).min(1, '至少需要 1 条上游 DNS').max(128)
    .refine((lines) => lines.some((line) => !line.startsWith('#')), '至少需要 1 条有效的非注释上游 DNS')
    .refine((lines) => lines.every(isValidAdGuardUpstreamLine), '上游 DNS 格式无效，请检查协议、IP 或分流语法'),
  upstreamMode: z.enum(ADGUARD_UPSTREAM_MODES),
  bootstrapDns: z.array(z.string().trim().min(1).max(128)).max(32)
    .refine((lines) => lines.every(isValidBootstrapDns), 'Bootstrap DNS 仅支持 IP 或 IP:端口'),
  fallbackDns: z.array(z.string().trim().min(1).max(512)).max(32)
    .refine((lines) => lines.every(isValidAdGuardUpstreamLine), '后备 DNS 格式无效'),
  upstreamTimeout: z.number().int().min(1).max(60),
  cacheEnabled: z.boolean(),
  cacheSize: z.number().int().min(0).max(268_435_456),
  cacheTtlMin: z.number().int().min(0).max(86_400),
  cacheTtlMax: z.number().int().min(0).max(604_800),
  cacheOptimistic: z.boolean(),
  dnssecEnabled: z.boolean(),
}).refine(
  (value) => value.cacheTtlMax === 0 || value.cacheTtlMin <= value.cacheTtlMax,
  { message: '最小缓存 TTL 不能大于最大缓存 TTL', path: ['cacheTtlMin'] },
);

export const adGuardTestUpstreamsInputSchema = z.object({
  upstreamDns: z.array(z.string().trim().min(1).max(512)).min(1).max(64)
    .refine((lines) => lines.some((line) => !line.startsWith('#')), '至少需要 1 条非注释上游 DNS')
    .refine((lines) => lines.every(isValidAdGuardUpstreamLine), '上游 DNS 格式无效'),
  bootstrapDns: z.array(z.string().trim().min(1).max(128)).max(32)
    .refine((lines) => lines.every(isValidBootstrapDns), 'Bootstrap DNS 格式无效')
    .default([]),
  fallbackDns: z.array(z.string().trim().min(1).max(512)).max(32)
    .refine((lines) => lines.every(isValidAdGuardUpstreamLine), '后备 DNS 格式无效')
    .default([]),
});

export const adGuardFilteringConfigInputSchema = z.object({
  enabled: z.boolean(),
  interval: z.number().int().refine(
    (value) => (ADGUARD_FILTER_INTERVALS as readonly number[]).includes(value),
    '更新间隔仅支持 0、1、12、24、72 或 168 小时',
  ),
});

export const adGuardAddFilterInputSchema = z.object({
  name: z.string().trim().min(1, '请输入订阅名称').max(120)
    .refine((value) => !CONTROL_CHAR_PATTERN.test(value), '订阅名称不能包含控制字符'),
  url: z.string().trim().min(1, '请输入订阅地址').max(1024)
    .refine(isValidFilterUrl, '订阅地址仅支持 http:// 或 https:// 链接'),
  whitelist: z.boolean().default(false),
});

export const adGuardUpdateFilterInputSchema = z.object({
  targetUrl: z.string().trim().min(1).max(1024),
  whitelist: z.boolean().default(false),
  name: z.string().trim().min(1, '请输入订阅名称').max(120)
    .refine((value) => !CONTROL_CHAR_PATTERN.test(value), '订阅名称不能包含控制字符'),
  url: z.string().trim().min(1, '请输入订阅地址').max(1024)
    .refine(isValidFilterUrl, '订阅地址仅支持 http:// 或 https:// 链接'),
  enabled: z.boolean(),
});

export const adGuardRemoveFilterInputSchema = z.object({
  url: z.string().trim().min(1).max(1024),
  whitelist: z.boolean().default(false),
});

export const adGuardUserRulesInputSchema = z.object({
  rules: z.array(z.string().max(512).refine(
    (line) => !CONTROL_CHAR_PATTERN.test(line),
    '自定义规则不能包含控制字符',
  )).max(5000, '自定义规则最多支持 5000 行'),
});

export const adGuardClientPayloadSchema = z.object({
  name: z.string().trim().min(1, '请输入客户端名称').max(80)
    .refine((value) => !CONTROL_CHAR_PATTERN.test(value), '客户端名称不能包含控制字符'),
  ids: z.array(z.string().trim().min(1).max(128)).min(1, '至少填写一个 IP、CIDR、MAC 或 ClientID').max(32)
    .refine((items) => items.every(isValidClientIdentifier), '客户端标识符格式无效（支持 IP、CIDR、MAC 或 ClientID）'),
  useGlobalSettings: z.boolean().default(true),
  filteringEnabled: z.boolean().default(true),
  parentalEnabled: z.boolean().default(false),
  safebrowsingEnabled: z.boolean().default(false),
  useGlobalBlockedServices: z.boolean().default(true),
  blockedServices: z.array(z.string().trim().min(1).max(64)).max(128).default([]),
  upstreams: z.array(z.string().trim().min(1).max(512)).max(32)
    .refine((items) => items.every(isValidAdGuardUpstreamLine), '客户端独立上游格式无效')
    .default([]),
  ignoreQuerylog: z.boolean().default(false),
  ignoreStatistics: z.boolean().default(false),
  tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
});

export const adGuardQueryLogParamsSchema = z.object({
  search: z.string().trim().max(256).default(''),
  responseStatus: z.enum(ADGUARD_QUERYLOG_STATUSES).default('all'),
  limit: z.number().int().min(1).max(200).default(50),
  olderThan: z.string().trim().max(64).optional(),
});

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function normalizeUpstreamMode(value: unknown): AdGuardUpstreamMode {
  if (value === 'parallel' || value === 'fastest_addr' || value === 'load_balance') return value;
  return 'load_balance';
}

function formatAdGuardError(error: unknown, fallback: string): Error {
  if (error instanceof AxiosError) {
    const status = error.response?.status;
    const rawData = error.response?.data;
    let detail = '';
    if (typeof rawData === 'string') {
      detail = rawData.trim().slice(0, 220);
    } else if (rawData && typeof rawData === 'object') {
      const rec = asRecord(rawData);
      const msg = rec.message ?? rec.error;
      if (typeof msg === 'string') detail = msg.trim().slice(0, 220);
    }
    if (status === 401 || status === 403) {
      return new Error('AdGuard Home 认证失败，请检查管理账号与密码配置');
    }
    if (status === 400 || status === 422) {
      return new Error(detail ? `AdGuard Home 拒绝了配置：${detail}` : `${fallback}（参数被拒绝）`);
    }
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
      return new Error(`${fallback}：连接 AdGuard Home 超时`);
    }
    if (error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND' || error.code === 'EHOSTUNREACH') {
      return new Error('无法连接 AdGuard Home 服务，请检查地址和网络连通性');
    }
    if (status) {
      return new Error(detail ? `AdGuard Home 返回 ${status}：${detail}` : `${fallback}（HTTP ${status}）`);
    }
  }
  if (error instanceof Error && error.message && !/authorization|password|basic /i.test(error.message)) {
    return new Error(error.message);
  }
  return new Error(fallback);
}

async function getAdGuardHttp(timeoutMs = 10_000): Promise<AxiosInstance> {
  if (isDemoHome()) return demoAdGuardHttp();
  const [baseUrl, username, password] = await Promise.all([
    getResolvedAppSetting('ADGUARD_URL'),
    getResolvedAppSetting('ADGUARD_USERNAME'),
    getResolvedAppSetting('ADGUARD_PASSWORD'),
  ]);
  if (
    typeof baseUrl !== 'string' || !baseUrl.trim()
    || typeof username !== 'string' || !username.trim()
    || typeof password !== 'string' || !password
  ) {
    throw new Error('尚未配置 AdGuard Home 连接信息（ADGUARD_URL / ADGUARD_USERNAME / ADGUARD_PASSWORD）');
  }
  const normalizedUrl = baseUrl.trim().replace(/\/+$/, '');
  const cacheKey = `${normalizedUrl}\u0000${username}\u0000${password}\u0000${timeoutMs}`;
  const cached = adminClientCache.get(cacheKey);
  if (cached) return cached;
  if (adminClientCache.size > 6) adminClientCache.clear();
  const auth = Buffer.from(`${username}:${password}`).toString('base64');
  const client = axios.create({
    baseURL: normalizedUrl,
    timeout: timeoutMs,
    httpAgent: adguardAdminHttpAgent,
    httpsAgent: adguardAdminHttpsAgent,
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/json',
    },
  });
  adminClientCache.set(cacheKey, client);
  return client;
}

function mapStatus(raw: unknown): AdGuardStatus {
  const data = asRecord(raw);
  return {
    version: typeof data.version === 'string' ? data.version : 'N/A',
    running: data.running === true,
    protectionEnabled: data.protection_enabled === true,
    dnsPort: Number(data.dns_port) || 0,
    dnsAddresses: asStringArray(data.dns_addresses),
  };
}

function mapDnsInfo(raw: unknown): AdGuardUpstreamSettings {
  const data = asRecord(raw);
  const cacheSize = Math.max(0, Math.round(Number(data.cache_size) || 0));
  return {
    upstreamDns: asStringArray(data.upstream_dns),
    upstreamMode: normalizeUpstreamMode(data.upstream_mode),
    bootstrapDns: asStringArray(data.bootstrap_dns),
    fallbackDns: asStringArray(data.fallback_dns),
    upstreamTimeout: Math.max(1, Math.round(Number(data.upstream_timeout) || 10)),
    cacheEnabled: typeof data.cache_enabled === 'boolean' ? data.cache_enabled : cacheSize > 0,
    cacheSize,
    cacheTtlMin: Math.max(0, Math.round(Number(data.cache_ttl_min) || 0)),
    cacheTtlMax: Math.max(0, Math.round(Number(data.cache_ttl_max) || 0)),
    cacheOptimistic: data.cache_optimistic === true,
    dnssecEnabled: data.dnssec_enabled === true,
    blockingMode: typeof data.blocking_mode === 'string' ? data.blocking_mode : 'default',
    protectionDisabledUntil: typeof data.protection_disabled_until === 'string' && data.protection_disabled_until
      ? data.protection_disabled_until
      : null,
  };
}

function mapFilterItem(raw: unknown, whitelist: boolean): AdGuardFilterItem | null {
  const item = asRecord(raw);
  const url = typeof item.url === 'string' ? item.url : '';
  if (!url) return null;
  return {
    id: Number(item.id) || 0,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : url,
    url,
    enabled: item.enabled === true,
    rulesCount: Math.max(0, Math.round(Number(item.rules_count) || 0)),
    lastUpdated: typeof item.last_updated === 'string' && item.last_updated ? item.last_updated : null,
    whitelist,
  };
}

function mapFilteringDetail(raw: unknown): AdGuardFilteringDetail {
  const data = asRecord(raw);
  const filters = Array.isArray(data.filters)
    ? data.filters.map((item) => mapFilterItem(item, false)).filter((item): item is AdGuardFilterItem => item !== null)
    : [];
  const whitelistFilters = Array.isArray(data.whitelist_filters)
    ? data.whitelist_filters.map((item) => mapFilterItem(item, true)).filter((item): item is AdGuardFilterItem => item !== null)
    : [];
  return {
    enabled: data.enabled === true,
    interval: Math.max(0, Math.round(Number(data.interval) || 0)),
    filters,
    whitelistFilters,
    userRules: asStringArray(data.user_rules),
  };
}

function mapClientItem(raw: unknown): AdGuardClientItem | null {
  const item = asRecord(raw);
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return null;
  return {
    name,
    ids: asStringArray(item.ids),
    useGlobalSettings: item.use_global_settings !== false,
    filteringEnabled: item.filtering_enabled === true,
    parentalEnabled: item.parental_enabled === true,
    safebrowsingEnabled: item.safebrowsing_enabled === true,
    useGlobalBlockedServices: item.use_global_blocked_services !== false,
    blockedServices: asStringArray(item.blocked_services),
    upstreams: asStringArray(item.upstreams),
    ignoreQuerylog: item.ignore_querylog === true,
    ignoreStatistics: item.ignore_statistics === true,
    tags: asStringArray(item.tags),
  };
}

function mapClientsOverview(raw: unknown): AdGuardClientsOverview {
  const data = asRecord(raw);
  const clients = Array.isArray(data.clients)
    ? data.clients.map(mapClientItem).filter((item): item is AdGuardClientItem => item !== null)
    : [];
  const autoClients = Array.isArray(data.auto_clients)
    ? data.auto_clients.flatMap((entry) => {
      const rec = asRecord(entry);
      const ip = typeof rec.ip === 'string' ? rec.ip.trim() : '';
      if (!ip) return [];
      return [{
        ip,
        name: typeof rec.name === 'string' ? rec.name.trim() : '',
        source: typeof rec.source === 'string' ? rec.source.trim() : '',
      }];
    })
    : [];
  return {
    clients,
    autoClients,
    supportedTags: asStringArray(data.supported_tags),
  };
}

function toAdGuardClientPayload(client: z.infer<typeof adGuardClientPayloadSchema>) {
  return {
    name: client.name,
    ids: client.ids,
    use_global_settings: client.useGlobalSettings,
    filtering_enabled: client.filteringEnabled,
    parental_enabled: client.parentalEnabled,
    safebrowsing_enabled: client.safebrowsingEnabled,
    use_global_blocked_services: client.useGlobalBlockedServices,
    blocked_services: client.blockedServices,
    upstreams: client.upstreams,
    ignore_querylog: client.ignoreQuerylog,
    ignore_statistics: client.ignoreStatistics,
    tags: client.tags,
  };
}

function toAdGuardDnsConfigBody(config: Pick<
  AdGuardUpstreamSettings,
  | 'upstreamDns'
  | 'upstreamMode'
  | 'bootstrapDns'
  | 'fallbackDns'
  | 'upstreamTimeout'
  | 'cacheEnabled'
  | 'cacheSize'
  | 'cacheTtlMin'
  | 'cacheTtlMax'
  | 'cacheOptimistic'
  | 'dnssecEnabled'
>) {
  return {
    upstream_dns: config.upstreamDns,
    upstream_mode: config.upstreamMode === 'load_balance' ? '' : config.upstreamMode,
    bootstrap_dns: config.bootstrapDns,
    fallback_dns: config.fallbackDns,
    upstream_timeout: config.upstreamTimeout,
    cache_enabled: config.cacheEnabled,
    cache_size: config.cacheSize,
    cache_ttl_min: config.cacheTtlMin,
    cache_ttl_max: config.cacheTtlMax,
    cache_optimistic: config.cacheOptimistic,
    dnssec_enabled: config.dnssecEnabled,
  };
}

function invalidateAdGuardCaches(): void {
  invalidateNetDashCache(NETDASH_CACHE_KEYS.adguard, NETDASH_CACHE_KEYS.aggregate);
}

/** 读取 AdGuard Home 完整配置快照（单子项降级容错，不因次要接口异常阻断主配置）。 */
export async function getAdGuardSettingsSnapshot(): Promise<AdGuardSettingsSnapshot> {
  const client = await getAdGuardHttp(10_000);
  const warnings: string[] = [];

  const [statusRes, dnsRes, filteringRes, clientsRes, queryLogConfigRes] = await Promise.allSettled([
    client.get('/control/status'),
    client.get('/control/dns_info'),
    client.get('/control/filtering/status'),
    client.get('/control/clients'),
    client.get('/control/querylog/config'),
  ]);

  if (
    statusRes.status === 'rejected'
    && dnsRes.status === 'rejected'
    && filteringRes.status === 'rejected'
  ) {
    throw formatAdGuardError(statusRes.reason, '读取 AdGuard Home 配置失败');
  }

  let status: AdGuardStatus | null = null;
  if (statusRes.status === 'fulfilled') status = mapStatus(statusRes.value.data);
  else warnings.push(formatAdGuardError(statusRes.reason, '读取服务状态失败').message);

  let dnsConfig: AdGuardUpstreamSettings | null = null;
  if (dnsRes.status === 'fulfilled') dnsConfig = mapDnsInfo(dnsRes.value.data);
  else warnings.push(formatAdGuardError(dnsRes.reason, '读取 DNS 上游配置失败').message);

  let filtering: AdGuardFilteringDetail | null = null;
  if (filteringRes.status === 'fulfilled') filtering = mapFilteringDetail(filteringRes.value.data);
  else warnings.push(formatAdGuardError(filteringRes.reason, '读取过滤订阅与规则失败').message);

  let clients: AdGuardClientsOverview | null = null;
  if (clientsRes.status === 'fulfilled') clients = mapClientsOverview(clientsRes.value.data);
  else warnings.push(formatAdGuardError(clientsRes.reason, '读取客户端配置失败').message);

  let queryLogConfig: AdGuardQueryLogConfig | null = null;
  if (queryLogConfigRes.status === 'fulfilled') {
    const cfg = asRecord(queryLogConfigRes.value.data);
    queryLogConfig = {
      enabled: cfg.enabled === true,
      intervalMs: Math.max(0, Math.round(Number(cfg.interval) || 0)),
      anonymizeClientIp: cfg.anonymize_client_ip === true,
    };
  }

  return {
    status,
    dnsConfig,
    filtering,
    clients,
    queryLogConfig,
    warnings,
    sampledAt: Date.now(),
  };
}

/** 切换 AdGuard Home 保护开关，并回读确认状态。 */
export async function setAdGuardProtection(
  input: z.infer<typeof adGuardProtectionInputSchema>,
): Promise<{
  status: AdGuardStatus;
  dnsConfig: AdGuardUpstreamSettings | null;
  previous: { protectionEnabled: boolean; protectionDisabledUntil: string | null } | null;
}> {
  const parsed = adGuardProtectionInputSchema.parse(input);
  const client = await getAdGuardHttp(10_000);

  let previous: { protectionEnabled: boolean; protectionDisabledUntil: string | null } | null = null;
  try {
    const [prevStatus, prevDns] = await Promise.all([
      client.get('/control/status'),
      client.get('/control/dns_info').catch(() => null),
    ]);
    previous = {
      protectionEnabled: mapStatus(prevStatus.data).protectionEnabled,
      protectionDisabledUntil: prevDns ? mapDnsInfo(prevDns.data).protectionDisabledUntil : null,
    };
  } catch {
    previous = null;
  }

  try {
    await client.post('/control/protection', {
      enabled: parsed.enabled,
      ...(parsed.enabled || parsed.durationMs === undefined ? {} : { duration: parsed.durationMs }),
    });
  } catch (error) {
    throw formatAdGuardError(error, '切换 AdGuard Home DNS 保护状态失败');
  }

  invalidateAdGuardCaches();
  try {
    const [statusRes, dnsRes] = await Promise.all([
      client.get('/control/status'),
      client.get('/control/dns_info').catch(() => null),
    ]);
    return {
      status: mapStatus(statusRes.data),
      dnsConfig: dnsRes ? mapDnsInfo(dnsRes.data) : null,
      previous,
    };
  } catch (error) {
    throw formatAdGuardError(error, '保护状态已发送，但回读核验失败，请手动刷新核对');
  }
}

/** 探测一组候选上游 DNS 服务器的连通性（只读，不落盘）。 */
export async function testAdGuardUpstreams(
  input: z.infer<typeof adGuardTestUpstreamsInputSchema>,
): Promise<AdGuardUpstreamTestResult> {
  const parsed = adGuardTestUpstreamsInputSchema.parse(input);
  const client = await getAdGuardHttp(18_000);
  try {
    const res = await client.post('/control/test_upstream_dns', {
      upstream_dns: parsed.upstreamDns,
      bootstrap_dns: parsed.bootstrapDns,
      fallback_dns: parsed.fallbackDns,
    });
    const data = asRecord(res.data);
    const results: AdGuardUpstreamTestItem[] = Object.entries(data).map(([server, status]) => {
      const message = typeof status === 'string' ? status : String(status ?? '');
      return {
        server,
        ok: message === 'OK',
        message: message === 'OK' ? '连通正常' : message,
      };
    });
    return {
      ok: results.length > 0 && results.every((item) => item.ok),
      results,
    };
  } catch (error) {
    throw formatAdGuardError(error, '测试上游 DNS 连通性失败');
  }
}

/** 保存 AdGuard Home DNS 上游与缓存配置：写前快照、写后核验、核验失败自动回滚。 */
export async function updateAdGuardDnsConfig(
  input: z.infer<typeof adGuardDnsConfigInputSchema>,
): Promise<{
  dnsConfig: AdGuardUpstreamSettings;
  previous: AdGuardUpstreamSettings | null;
  recovered: boolean;
}> {
  const parsed = adGuardDnsConfigInputSchema.parse(input);
  const client = await getAdGuardHttp(12_000);

  let previous: AdGuardUpstreamSettings | null = null;
  try {
    previous = mapDnsInfo((await client.get('/control/dns_info')).data);
  } catch {
    previous = null;
  }

  try {
    await client.post('/control/dns_config', toAdGuardDnsConfigBody(parsed));
  } catch (error) {
    throw formatAdGuardError(error, '保存 AdGuard Home DNS 配置失败');
  }

  invalidateAdGuardCaches();
  try {
    const verified = mapDnsInfo((await client.get('/control/dns_info')).data);
    if (verified.upstreamDns.length === 0) {
      throw new Error('回读显示上游 DNS 为空');
    }
    return { dnsConfig: verified, previous, recovered: false };
  } catch (verifyError) {
    let recovered = false;
    if (previous) {
      try {
        await client.post('/control/dns_config', toAdGuardDnsConfigBody(previous));
        invalidateAdGuardCaches();
        recovered = true;
      } catch {
        recovered = false;
      }
    }
    const baseMsg = formatAdGuardError(verifyError, 'DNS 配置写入后回读校验失败').message;
    throw new Error(
      recovered
        ? `${baseMsg}，已自动回滚至修改前配置`
        : `${baseMsg}，自动回滚未确认，请刷新核对当前 DNS 配置`,
    );
  }
}

/** 清空 AdGuard Home DNS 缓存。 */
export async function clearAdGuardCache(): Promise<{ cleared: true }> {
  const client = await getAdGuardHttp(10_000);
  try {
    await client.post('/control/cache_clear');
    invalidateAdGuardCaches();
    return { cleared: true };
  } catch (error) {
    throw formatAdGuardError(error, '清空 AdGuard Home DNS 缓存失败');
  }
}

/** 更新全局过滤开关与自动更新间隔（失败自动回滚旧设置）。 */
export async function updateAdGuardFilteringConfig(
  input: z.infer<typeof adGuardFilteringConfigInputSchema>,
): Promise<{
  filtering: AdGuardFilteringDetail;
  previous: { enabled: boolean; interval: number } | null;
}> {
  const parsed = adGuardFilteringConfigInputSchema.parse(input);
  const client = await getAdGuardHttp(10_000);

  let previous: { enabled: boolean; interval: number } | null = null;
  try {
    const current = mapFilteringDetail((await client.get('/control/filtering/status')).data);
    previous = { enabled: current.enabled, interval: current.interval };
  } catch {
    previous = null;
  }

  try {
    await client.post('/control/filtering/config', {
      enabled: parsed.enabled,
      interval: parsed.interval,
    });
  } catch (error) {
    throw formatAdGuardError(error, '保存过滤总配置失败');
  }

  invalidateAdGuardCaches();
  try {
    const filtering = mapFilteringDetail((await client.get('/control/filtering/status')).data);
    return { filtering, previous };
  } catch (error) {
    if (previous) {
      await client.post('/control/filtering/config', previous).catch(() => undefined);
    }
    throw formatAdGuardError(error, '过滤配置写入后回读失败');
  }
}

/** 新增过滤订阅（拦截或白名单）。 */
export async function addAdGuardFilter(
  input: z.infer<typeof adGuardAddFilterInputSchema>,
): Promise<{ filtering: AdGuardFilteringDetail }> {
  const parsed = adGuardAddFilterInputSchema.parse(input);
  const client = await getAdGuardHttp(20_000);
  try {
    await client.post('/control/filtering/add_url', {
      name: parsed.name,
      url: parsed.url,
      whitelist: parsed.whitelist,
    });
  } catch (error) {
    throw formatAdGuardError(error, '添加过滤订阅失败');
  }
  invalidateAdGuardCaches();
  const filtering = mapFilteringDetail((await client.get('/control/filtering/status')).data);
  return { filtering };
}

/** 编辑或启停单个过滤订阅。 */
export async function updateAdGuardFilter(
  input: z.infer<typeof adGuardUpdateFilterInputSchema>,
): Promise<{ filtering: AdGuardFilteringDetail }> {
  const parsed = adGuardUpdateFilterInputSchema.parse(input);
  const client = await getAdGuardHttp(20_000);
  try {
    await client.post('/control/filtering/set_url', {
      url: parsed.targetUrl,
      whitelist: parsed.whitelist,
      data: {
        name: parsed.name,
        url: parsed.url,
        enabled: parsed.enabled,
      },
    });
  } catch (error) {
    throw formatAdGuardError(error, '更新过滤订阅失败');
  }
  invalidateAdGuardCaches();
  const filtering = mapFilteringDetail((await client.get('/control/filtering/status')).data);
  return { filtering };
}

/** 删除过滤订阅，同时返回被删条目的快照供撤销恢复。 */
export async function removeAdGuardFilter(
  input: z.infer<typeof adGuardRemoveFilterInputSchema>,
): Promise<{ filtering: AdGuardFilteringDetail; removed: AdGuardFilterItem | null }> {
  const parsed = adGuardRemoveFilterInputSchema.parse(input);
  const client = await getAdGuardHttp(12_000);

  let removed: AdGuardFilterItem | null = null;
  try {
    const current = mapFilteringDetail((await client.get('/control/filtering/status')).data);
    const pool = parsed.whitelist ? current.whitelistFilters : current.filters;
    removed = pool.find((item) => item.url === parsed.url) ?? null;
  } catch {
    removed = null;
  }

  try {
    await client.post('/control/filtering/remove_url', {
      url: parsed.url,
      whitelist: parsed.whitelist,
    });
  } catch (error) {
    throw formatAdGuardError(error, '删除过滤订阅失败');
  }
  invalidateAdGuardCaches();
  const filtering = mapFilteringDetail((await client.get('/control/filtering/status')).data);
  return { filtering, removed };
}

/** 手动触发更新全部黑名单或白名单过滤订阅。 */
export async function refreshAdGuardFilters(
  whitelist = false,
): Promise<{ updated: number; filtering: AdGuardFilteringDetail }> {
  const client = await getAdGuardHttp(25_000);
  let updated = 0;
  try {
    const res = await client.post('/control/filtering/refresh', { whitelist });
    updated = Math.max(0, Math.round(Number(asRecord(res.data).updated) || 0));
  } catch (error) {
    throw formatAdGuardError(error, '刷新过滤订阅失败');
  }
  invalidateAdGuardCaches();
  const filtering = mapFilteringDetail((await client.get('/control/filtering/status')).data);
  return { updated, filtering };
}

/** 全量保存自定义过滤规则（写前快照，写后回读校验，失败自动尝试恢复旧规则）。 */
export async function setAdGuardUserRules(
  input: z.infer<typeof adGuardUserRulesInputSchema>,
): Promise<{
  filtering: AdGuardFilteringDetail;
  previousRules: string[] | null;
}> {
  const parsed = adGuardUserRulesInputSchema.parse(input);
  const normalizedRules = parsed.rules
    .map((line) => line.replace(/\r$/, ''))
    .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));
  const client = await getAdGuardHttp(12_000);

  let previousRules: string[] | null = null;
  try {
    previousRules = mapFilteringDetail((await client.get('/control/filtering/status')).data).userRules;
  } catch {
    previousRules = null;
  }

  try {
    await client.post('/control/filtering/set_rules', { rules: normalizedRules });
  } catch (error) {
    throw formatAdGuardError(error, '保存自定义规则失败');
  }

  invalidateAdGuardCaches();
  try {
    const filtering = mapFilteringDetail((await client.get('/control/filtering/status')).data);
    return { filtering, previousRules };
  } catch (error) {
    let recovered = false;
    if (previousRules) {
      try {
        await client.post('/control/filtering/set_rules', { rules: previousRules });
        invalidateAdGuardCaches();
        recovered = true;
      } catch {
        recovered = false;
      }
    }
    const baseMsg = formatAdGuardError(error, '自定义规则写入后回读校验失败').message;
    throw new Error(recovered ? `${baseMsg}，已自动恢复原规则` : `${baseMsg}，请刷新核对当前规则`);
  }
}

/** 增量添加单条自定义规则（去重并保留写前快照）。 */
export async function appendAdGuardUserRule(ruleRaw: string): Promise<{
  filtering: AdGuardFilteringDetail;
  previousRules: string[];
  added: boolean;
}> {
  const rule = ruleRaw.trim();
  if (!rule || rule.length > 512 || CONTROL_CHAR_PATTERN.test(rule)) {
    throw new Error('自定义规则格式无效');
  }
  const client = await getAdGuardHttp(12_000);
  const current = mapFilteringDetail((await client.get('/control/filtering/status')).data);
  if (current.userRules.some((line) => line.trim() === rule)) {
    return { filtering: current, previousRules: current.userRules, added: false };
  }
  const nextRules = [...current.userRules, rule];
  const saved = await setAdGuardUserRules({ rules: nextRules });
  return { filtering: saved.filtering, previousRules: current.userRules, added: true };
}

/** 实时检查单个域名在 AdGuard Home 当前规则下的过滤命中情况。 */
export async function checkAdGuardHost(rawDomain: string): Promise<AdGuardCheckHostResult> {
  const domain = normalizeCheckHostDomain(rawDomain);
  if (!domain) throw new Error('请输入有效的域名或网址');
  const client = await getAdGuardHttp(10_000);
  try {
    const res = await client.get('/control/filtering/check_host', { params: { name: domain } });
    const data = asRecord(res.data);
    const rules = Array.isArray(data.rules)
      ? data.rules
        .map((entry) => {
          const rec = asRecord(entry);
          return typeof rec.text === 'string' ? rec.text : '';
        })
        .filter(Boolean)
      : [];
    const rule = typeof data.rule === 'string' && data.rule ? data.rule : (rules[0] ?? null);
    return {
      domain,
      reason: typeof data.reason === 'string' ? data.reason : 'NotFilteredNotFound',
      rule,
      rules,
      filterId: typeof data.filter_id === 'number' ? data.filter_id : null,
      serviceName: typeof data.service_name === 'string' && data.service_name ? data.service_name : null,
      cname: typeof data.cname === 'string' && data.cname ? data.cname : null,
      ipAddresses: asStringArray(data.ip_addrs),
    };
  } catch (error) {
    throw formatAdGuardError(error, '检查域名过滤规则失败');
  }
}

/** 分页查询 AdGuard Home 实时查询日志。 */
export async function queryAdGuardLog(
  rawParams: Partial<z.infer<typeof adGuardQueryLogParamsSchema>>,
): Promise<AdGuardQueryLogPage> {
  const params = adGuardQueryLogParamsSchema.parse(rawParams);
  const client = await getAdGuardHttp(12_000);
  try {
    const res = await client.get('/control/querylog', {
      params: {
        limit: params.limit,
        ...(params.search ? { search: params.search } : {}),
        ...(params.responseStatus !== 'all' ? { response_status: params.responseStatus } : {}),
        ...(params.olderThan ? { older_than: params.olderThan } : {}),
      },
    });
    const data = asRecord(res.data);
    const rows = Array.isArray(data.data) ? data.data : [];
    const items: AdGuardQueryLogItem[] = rows.map((entry) => {
      const row = asRecord(entry);
      const question = asRecord(row.question);
      const clientInfo = asRecord(row.client_info);
      const rules = Array.isArray(row.rules)
        ? row.rules
          .map((item) => {
            const text = asRecord(item).text;
            return typeof text === 'string' ? text : '';
          })
          .filter(Boolean)
        : (typeof row.rule === 'string' && row.rule ? [row.rule] : []);
      const answers = Array.isArray(row.answer)
        ? row.answer
          .slice(0, 3)
          .map((ans) => {
            const rec = asRecord(ans);
            const value = typeof rec.value === 'string' ? rec.value : '';
            const type = typeof rec.type === 'string' ? rec.type : '';
            return type && value ? `${type}:${value}` : value;
          })
          .filter(Boolean)
          .join(', ')
        : '';
      const elapsed = Number(row.elapsedMs);
      return {
        time: typeof row.time === 'string' ? row.time : '',
        domain: typeof question.name === 'string' ? question.name.replace(/\.$/, '') : '',
        type: typeof question.type === 'string' ? question.type : '',
        client: typeof row.client === 'string' ? row.client : '',
        clientName: typeof clientInfo.name === 'string' && clientInfo.name.trim() ? clientInfo.name.trim() : null,
        status: typeof row.status === 'string' ? row.status : '',
        reason: typeof row.reason === 'string' ? row.reason : '',
        rules,
        upstream: typeof row.upstream === 'string' ? row.upstream : '',
        cached: row.cached === true,
        elapsedMs: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : 0,
        answerSummary: answers,
      };
    });
    const oldest = typeof data.oldest === 'string' && data.oldest ? data.oldest : null;
    return { items, oldest };
  } catch (error) {
    throw formatAdGuardError(error, '读取 AdGuard Home 查询日志失败');
  }
}

/** 新增持久化客户端配置。 */
export async function addAdGuardClient(
  input: z.infer<typeof adGuardClientPayloadSchema>,
): Promise<{ clients: AdGuardClientsOverview }> {
  const parsed = adGuardClientPayloadSchema.parse(input);
  const client = await getAdGuardHttp(10_000);
  try {
    await client.post('/control/clients/add', toAdGuardClientPayload(parsed));
  } catch (error) {
    throw formatAdGuardError(error, '新增客户端配置失败');
  }
  invalidateAdGuardCaches();
  const clients = mapClientsOverview((await client.get('/control/clients')).data);
  return { clients };
}

/** 更新持久化客户端配置（返回更新前快照供回滚）。 */
export async function updateAdGuardClient(
  originalNameRaw: string,
  input: z.infer<typeof adGuardClientPayloadSchema>,
): Promise<{ clients: AdGuardClientsOverview; previous: AdGuardClientItem | null }> {
  const originalName = originalNameRaw.trim();
  if (!originalName || originalName.length > 80 || CONTROL_CHAR_PATTERN.test(originalName)) {
    throw new Error('原客户端名称无效');
  }
  const parsed = adGuardClientPayloadSchema.parse(input);
  const client = await getAdGuardHttp(10_000);

  let previous: AdGuardClientItem | null = null;
  try {
    const current = mapClientsOverview((await client.get('/control/clients')).data);
    previous = current.clients.find((item) => item.name === originalName) ?? null;
  } catch {
    previous = null;
  }

  try {
    await client.post('/control/clients/update', {
      name: originalName,
      data: toAdGuardClientPayload(parsed),
    });
  } catch (error) {
    throw formatAdGuardError(error, '更新客户端配置失败');
  }
  invalidateAdGuardCaches();
  const clients = mapClientsOverview((await client.get('/control/clients')).data);
  return { clients, previous };
}

/** 删除持久化客户端配置（返回被删客户端快照供撤销重建）。 */
export async function deleteAdGuardClient(
  nameRaw: string,
): Promise<{ clients: AdGuardClientsOverview; removed: AdGuardClientItem | null }> {
  const name = nameRaw.trim();
  if (!name || name.length > 80 || CONTROL_CHAR_PATTERN.test(name)) {
    throw new Error('客户端名称无效');
  }
  const client = await getAdGuardHttp(10_000);

  let removed: AdGuardClientItem | null = null;
  try {
    const current = mapClientsOverview((await client.get('/control/clients')).data);
    removed = current.clients.find((item) => item.name === name) ?? null;
  } catch {
    removed = null;
  }

  try {
    await client.post('/control/clients/delete', { name });
  } catch (error) {
    throw formatAdGuardError(error, '删除客户端配置失败');
  }
  invalidateAdGuardCaches();
  const clients = mapClientsOverview((await client.get('/control/clients')).data);
  return { clients, removed };
}
