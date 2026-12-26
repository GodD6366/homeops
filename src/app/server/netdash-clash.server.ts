import { BlockList, isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoMihomo } from '@/app/server/demo-appliances.server';
import { getResolvedAppSetting } from '@/app/server/app-config.server';
import {
  getNetDashCachedResult,
  invalidateNetDashCache,
  NETDASH_CACHE_KEYS,
} from '@/app/server/netdash-cache.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';

import type { OpenWrtUbusCall } from '@/app/server/netdash-openwrt.server';
import type {
  ClashConfigValidationResult,
  ClashGroupDelayResult,
  ClashLogLevel,
  ClashMode,
  ClashOverviewSnapshot,
  ClashProxyDelayResult,
  ClashProxyGroup,
  ClashProxyNode,
  ClashProxyProviderItem,
  ClashReloadResult,
  ClashReloadStrategy,
  ClashRuleItem,
  ClashRuleProviderItem,
  ClashRulesResponse,
  ClashRuntimeConfig,
  ClashSelectProxyResult,
  ClashSetModeResult,
  ClashSubscriptionTrafficInfo,
  ClashSwitchProfileResult,
  NikkiCustomRuleItem,
  NikkiProfileFile,
  NikkiRuleType,
  NikkiServiceMeta,
  NikkiSubscriptionItem,
  NikkiSubscriptionPrefer,
} from '@/app/types/netdash-clash.type';

const CONTROLLER_CONFIG_TTL_MS = 5 * 60_000;
const RULES_CACHE_KEY = 'netdash:clash:rules';
const RULES_CACHE_TTL_MS = 5_000;
const NIKKI_PROFILES_DIR = '/etc/nikki/profiles';
const NIKKI_RUN_DIR = '/etc/nikki/run';
const NIKKI_RUN_CONFIG_PATH = '/etc/nikki/run/config.yaml';

export const DEFAULT_CLASH_TEST_URL = 'https://www.gstatic.com/generate_204';
export const DEFAULT_CLASH_TEST_TIMEOUT_MS = 5000;

export const CLASH_MODES: readonly ClashMode[] = ['rule', 'global', 'direct'];
export const CLASH_LOG_LEVELS: readonly ClashLogLevel[] = ['silent', 'error', 'warning', 'info', 'debug'];
export const NIKKI_RULE_TYPES: readonly NikkiRuleType[] = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-WILDCARD',
  'DOMAIN-REGEX',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'DST-PORT',
  'GEOSITE',
  'GEOIP',
  'RULE-SET',
  'PROCESS-NAME',
  'MATCH',
];

const BUILTIN_RULE_TARGETS = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'GLOBAL']);
const SELECTABLE_GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'Smart']);
const GROUP_TYPES = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance', 'Relay', 'Smart']);

const PRIVATE_SUBNETS = new BlockList();
for (const subnet of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '224.0.0.0/3',
]) {
  const [address, prefix] = subnet.split('/');
  PRIVATE_SUBNETS.addSubnet(address, Number(prefix), 'ipv4');
}
for (const subnet of ['::1/128', '::/128', 'fc00::/7', 'fe80::/10', 'ff00::/8']) {
  const [address, prefix] = subnet.split('/');
  PRIVATE_SUBNETS.addSubnet(address, Number(prefix), 'ipv6');
}

const runtimeGlobal = globalThis as typeof globalThis & {
  clashWriteQueue?: Promise<void>;
};

function enqueueClashWrite<T>(task: () => Promise<T>): Promise<T> {
  const prev = runtimeGlobal.clashWriteQueue ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  runtimeGlobal.clashWriteQueue = next.then(() => undefined, () => undefined);
  return next;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function asOptionalText(value: unknown): string | null {
  const text = asText(value);
  return text ? text : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asUciBool(value: unknown, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  return fallback;
}

function asClashMode(value: unknown): ClashMode | null {
  const text = asText(value).toLowerCase();
  if (text === 'rule' || text === 'global' || text === 'direct') return text;
  return null;
}

function asClashLogLevel(value: unknown): ClashLogLevel | null {
  const text = asText(value).toLowerCase();
  if (text === 'silent' || text === 'error' || text === 'warning' || text === 'info' || text === 'debug') {
    return text;
  }
  return null;
}

function parseByteText(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  const text = asText(value);
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    return Number.isFinite(num) ? num : null;
  }
  const match = text.match(/^(\d+(?:\.\d+)?)\s*([KMGTPE])i?B?$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  const power: Record<string, number> = { K: 1, M: 2, G: 3, T: 4, P: 5, E: 6 };
  return Number.isFinite(amount) ? Math.round(amount * (1024 ** (power[unit] ?? 0))) : null;
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? value * 1000 : value;
  }
  const text = asText(value);
  if (!text) return null;
  if (/^\d{9,13}$/.test(text)) {
    const numeric = Number(text);
    return numeric < 1e12 ? numeric * 1000 : numeric;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/** 脱敏订阅与信息 URL，隐藏查询串和长 Token 路径段，避免凭据泄露给客户端或 MCP。 */
export function maskSecretUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const safeSegments = segments.map((seg, index) => {
      if (index === segments.length - 1 && seg.length > 12) return '***';
      if (/[0-9a-f]{16,}/i.test(seg) || seg.length > 24) return '***';
      return seg;
    });
    const pathPart = safeSegments.length ? `/${safeSegments.join('/')}` : '';
    const queryPart = parsed.search ? '?***' : '';
    return `${parsed.protocol}//${parsed.host}${pathPart}${queryPart}`;
  } catch {
    return '已配置（隐藏原始地址）';
  }
}

/** 校验订阅地址与测速地址：仅允许公网 HTTP(S) 主机，禁止内网/环回/凭据 URL。 */
export function validatePublicHttpUrl(raw: string, label = '地址'): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`${label}格式无效`);
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`${label}必须是有效的 HTTP 或 HTTPS 链接`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${label}仅支持 http:// 或 https:// 协议`);
  }
  if (url.username || url.password) {
    throw new Error(`${label}不允许携带内嵌用户名或密码`);
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`${label}不允许指向本机或内网域名`);
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4 && PRIVATE_SUBNETS.check(host, 'ipv4')) {
    throw new Error(`${label}不允许指向内网或保留 IPv4 地址`);
  }
  if (ipVersion === 6 && PRIVATE_SUBNETS.check(host, 'ipv6')) {
    throw new Error(`${label}不允许指向内网或保留 IPv6 地址`);
  }
  return url.toString();
}

function validateSafeIdentifier(raw: string, label: string, maxLen = 160): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error(`${label}无效`);
  }
  return trimmed;
}

function validateRuleMatcher(type: NikkiRuleType, matcher: string): string {
  const trimmed = matcher.trim();
  if (type === 'MATCH') return '';
  if (!trimmed || trimmed.length > 256 || /[,\r\n\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('规则匹配内容不能为空，且不能包含逗号或控制字符');
  }
  if (type === 'DST-PORT') {
    if (!/^\d{1,5}(?:-\d{1,5})?$/.test(trimmed)) {
      throw new Error('端口规则格式应为端口号（如 443）或端口范围（如 8000-9000）');
    }
    const parts = trimmed.split('-').map(Number);
    if (parts.some((port) => port < 1 || port > 65535) || (parts.length === 2 && parts[0] > parts[1])) {
      throw new Error('端口范围必须在 1–65535 之间');
    }
  } else if (type === 'IP-CIDR' || type === 'SRC-IP-CIDR') {
    const [ip, prefix] = trimmed.split('/');
    const mask = prefix === undefined ? 32 : Number(prefix);
    if (isIP(ip) !== 4 || !Number.isInteger(mask) || mask < 0 || mask > 32) {
      throw new Error('IPv4 CIDR 格式无效，例如 1.2.3.0/24');
    }
  } else if (type === 'IP-CIDR6') {
    const [ip, prefix] = trimmed.split('/');
    const mask = prefix === undefined ? 128 : Number(prefix);
    if (isIP(ip) !== 6 || !Number.isInteger(mask) || mask < 0 || mask > 128) {
      throw new Error('IPv6 CIDR 格式无效，例如 2001:db8::/32');
    }
  } else if (type === 'DOMAIN' || type === 'DOMAIN-SUFFIX') {
    if (!/^[a-zA-Z0-9.-]+$/.test(trimmed) || !trimmed.includes('.') || trimmed.startsWith('.') || trimmed.endsWith('.')) {
      throw new Error('域名格式无效，例如 example.com');
    }
  } else if (type === 'GEOIP') {
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(trimmed)) {
      throw new Error('GEOIP 代码格式无效，例如 CN、PRIVATE');
    }
  }
  return trimmed;
}

async function ensureOpenWrtSource(): Promise<void> {
  const config = await getNetDashConfig();
  if (config.routerSource !== 'openwrt') {
    throw new Error('当前路由数据源不是 OpenWrt，无法管理 Nikki / Mihomo');
  }
}

/** 仅允许已配置的局域网 OpenWrt 地址，避免 SSRF。 */
async function resolveRouterHost(): Promise<string> {
  const configured = await getResolvedAppSetting('OPENWRT_ROUTER_URL');
  const raw = typeof configured === 'string' && configured.trim() ? configured.trim() : '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('OpenWrt 路由地址格式无效');
  }
  if (
    isIP(url.hostname) !== 4
    || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)
    || url.protocol !== 'http:'
    || url.username
    || url.password
  ) {
    throw new Error('未配置有效的局域网 OpenWrt 控制器地址');
  }
  return url.hostname;
}

interface MihomoControllerInfo {
  host: string;
  port: string;
  secret: string;
}

async function getMihomoController(forceRefresh = false): Promise<MihomoControllerInfo> {
  if (forceRefresh) {
    invalidateNetDashCache(NETDASH_CACHE_KEYS.mihomoController);
  }
  return getNetDashCachedResult(
    NETDASH_CACHE_KEYS.mihomoController,
    CONTROLLER_CONFIG_TTL_MS,
    async () => {
      const host = await resolveRouterHost();
      const [listenRes, secretRes] = await executeOpenWrtUbus((_call, _state, batchCall) => batchCall([
        { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option: 'api_listen' }, allowErrorCodes: [4] },
        { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin', option: 'api_secret' }, allowErrorCodes: [4] },
      ]));
      const listenRaw = asText(listenRes.value);
      const port = listenRaw.match(/:(\d{1,5})$/)?.[1] ?? '';
      const secret = typeof secretRes.value === 'string' ? secretRes.value : '';
      if (!port) {
        throw new Error('Nikki 未配置 Mihomo 外部控制器监听端口（nikki.mixin.api_listen）');
      }
      return { host, port, secret };
    },
  );
}

interface MihomoRequestOptions {
  method?: 'GET' | 'PUT' | 'PATCH' | 'POST' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
  allowStatus?: number[];
}

class MihomoHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'MihomoHttpError';
  }
}

async function mihomoFetch<T = unknown>(
  path: string,
  options: MihomoRequestOptions = {},
  retriedAuth = false,
): Promise<{ status: number; data: T | null }> {
  if (isDemoHome()) return { status: 200, data: await demoMihomo(path, options) as T };
  const { host, port, secret } = await getMihomoController(retriedAuth);
  const headers: Record<string, string> = {};
  if (secret) headers.Authorization = `Bearer ${secret}`;
  let payload: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`http://${host}:${port}${path}`, {
      method: options.method ?? 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? 6000),
      headers,
      body: payload,
    });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new Error(isTimeout ? 'Mihomo 控制器请求超时，请检查路由器代理服务状态' : '无法连接到 Mihomo 外部控制器');
  }

  if (response.status === 401 && !retriedAuth) {
    return mihomoFetch<T>(path, options, true);
  }

  if (response.status === 204) {
    return { status: 204, data: null };
  }

  const text = await response.text().catch(() => '');
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok && !options.allowStatus?.includes(response.status)) {
    const detail = asText(asRecord(parsed).message);
    const safeDetail = detail && detail.length <= 200 ? detail : `HTTP ${response.status}`;
    throw new MihomoHttpError(response.status, `Mihomo 控制器拒绝请求：${safeDetail}`);
  }

  return { status: response.status, data: parsed as T | null };
}

function invalidateClashCaches(includeController = false): void {
  const keys: string[] = [
    RULES_CACHE_KEY,
    'netdash:proxy-health',
    NETDASH_CACHE_KEYS.flows,
    NETDASH_CACHE_KEYS.proxyDetails,
    NETDASH_CACHE_KEYS.nikki,
    NETDASH_CACHE_KEYS.aggregate,
  ];
  if (includeController) keys.push(NETDASH_CACHE_KEYS.mihomoController);
  invalidateNetDashCache(...keys);
}

/** 防止覆盖 OpenWrt 中其他会话尚未提交的 nikki UCI 变更。 */
async function assertNoPendingNikkiUciChanges(call: OpenWrtUbusCall): Promise<void> {
  const res = await call({
    object: 'uci',
    method: 'changes',
    args: { config: 'nikki' },
    allowErrorCodes: [4],
  });
  const changes = asRecord(res.changes);
  const nikkiChanges = changes.nikki;
  if (Array.isArray(nikkiChanges) && nikkiChanges.length > 0) {
    throw new Error('路由器存在未提交的 Nikki UCI 变更，为防止覆盖冲突已中止写入，请先在路由器确认后再操作');
  }
}

async function waitForMihomoReady(timeoutMs = 16_000): Promise<{ ready: boolean; mode: ClashMode | null; groupCount: number | null }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const [cfgRes, proxiesRes] = await Promise.all([
        mihomoFetch<Record<string, unknown>>('/configs', { timeoutMs: 2500 }),
        mihomoFetch<Record<string, unknown>>('/proxies', { timeoutMs: 2500 }),
      ]);
      const mode = asClashMode(asRecord(cfgRes.data).mode);
      const proxiesMap = asRecord(asRecord(proxiesRes.data).proxies);
      const groupCount = Object.values(proxiesMap).filter((item) => Array.isArray(asRecord(item).all)).length;
      if (mode && Object.keys(proxiesMap).length > 0) {
        return { ready: true, mode, groupCount };
      }
    } catch {
      // 等待 Mihomo 核心重启恢复
    }
    await delay(900);
  }
  return { ready: false, mode: null, groupCount: null };
}

function parseSubscriptionTrafficFromUci(item: Record<string, unknown>): ClashSubscriptionTrafficInfo {
  const upload = parseByteText(item.upload);
  const download = parseByteText(item.download);
  const used = parseByteText(item.used) ?? (upload !== null && download !== null ? upload + download : null);
  const total = parseByteText(item.total);
  const available = parseByteText(item.avaliable ?? item.available)
    ?? (total !== null && used !== null ? Math.max(0, total - used) : null);
  const expire = parseTimestamp(item.expire);
  return { upload, download, used, total, available, expire };
}

function parseNikkiUciState(input: {
  configSection: Record<string, unknown>;
  mixinSection: Record<string, unknown>;
  subscriptionValues: Record<string, unknown>;
  ruleValues: Record<string, unknown>;
  versionInfo: Record<string, unknown>;
  profileFilesRaw: unknown[];
}): {
  nikki: NikkiServiceMeta;
  subscriptions: NikkiSubscriptionItem[];
  profileFiles: NikkiProfileFile[];
  uciRules: NikkiCustomRuleItem[];
} {
  const activeProfile = asOptionalText(input.configSection.profile);
  const apiListen = asText(input.mixinSection.api_listen);
  const apiPortMatch = apiListen.match(/:(\d{1,5})$/)?.[1];
  const nikki: NikkiServiceMeta = {
    enabled: asUciBool(input.configSection.enabled, false),
    activeProfile,
    testProfile: asUciBool(input.configSection.test_profile, true),
    fastReload: asUciBool(input.configSection.fast_reload, false),
    scheduledRestart: asUciBool(input.configSection.scheduled_restart, false),
    scheduledRestartCron: asOptionalText(input.configSection.scheduled_restart_cron),
    uciMode: asClashMode(input.mixinSection.mode),
    uciLogLevel: asClashLogLevel(input.mixinSection.log_level),
    uciRulesEnabled: asUciBool(input.mixinSection.rule, false),
    uciRuleProvidersEnabled: asUciBool(input.mixinSection.rule_provider, false),
    apiPort: apiPortMatch ? Number(apiPortMatch) : null,
    appVersion: asOptionalText(input.versionInfo.app),
    coreVersion: asOptionalText(input.versionInfo.core),
  };

  const subscriptions: Array<{ order: number; item: NikkiSubscriptionItem }> = [];
  for (const [key, raw] of Object.entries(input.subscriptionValues)) {
    const item = asRecord(raw);
    if (item['.type'] && item['.type'] !== 'subscription') continue;
    const id = asText(item['.name']) || key;
    if (!id) continue;
    const rawUrl = asText(item.url);
    const rawInfoUrl = asText(item.info_url);
    const preferRaw = asText(item.prefer).toLowerCase();
    const prefer: NikkiSubscriptionPrefer = preferRaw === 'local' ? 'local' : 'remote';
    subscriptions.push({
      order: typeof item['.index'] === 'number' ? item['.index'] : subscriptions.length,
      item: {
        id,
        name: asText(item.name) || id,
        maskedUrl: rawUrl ? maskSecretUrl(rawUrl) : '',
        maskedInfoUrl: rawInfoUrl ? maskSecretUrl(rawInfoUrl) : null,
        hasUrl: Boolean(rawUrl),
        userAgent: asText(item.user_agent) || 'clash',
        prefer,
        usedText: asOptionalText(item.used),
        totalText: asOptionalText(item.total),
        availableText: asOptionalText(item.avaliable ?? item.available),
        expireText: asOptionalText(item.expire),
        updatedText: asOptionalText(item.update),
        traffic: parseSubscriptionTrafficFromUci(item),
        isActive: activeProfile === `subscription:${id}`,
      },
    });
  }
  subscriptions.sort((a, b) => a.order - b.order);

  const profileFiles: NikkiProfileFile[] = [];
  for (const entry of input.profileFilesRaw) {
    const rec = asRecord(entry);
    const name = asText(rec.name);
    const entryType = asText(rec.type);
    if (!name || (entryType && entryType !== 'file')) continue;
    if (!/\.(ya?ml)$/i.test(name)) continue;
    const id = `file:${name}`;
    profileFiles.push({
      id,
      name,
      size: asNumber(rec.size),
      mtime: parseTimestamp(rec.mtime),
      isActive: activeProfile === id,
    });
  }
  profileFiles.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const uciRules: Array<{ order: number; item: NikkiCustomRuleItem }> = [];
  for (const [key, raw] of Object.entries(input.ruleValues)) {
    const item = asRecord(raw);
    if (item['.type'] && item['.type'] !== 'rule') continue;
    const id = asText(item['.name']) || key;
    if (!id) continue;
    const owner = asOptionalText(item.owner);
    uciRules.push({
      order: typeof item['.index'] === 'number' ? item['.index'] : uciRules.length,
      item: {
        id,
        enabled: asUciBool(item.enabled, true),
        type: asText(item.type) || 'DOMAIN-SUFFIX',
        matcher: asText(item.matcher),
        node: asText(item.node) || 'GLOBAL',
        noResolve: asUciBool(item.no_resolve, false),
        owner,
        managedByHomeOps: owner === 'homeops' || id.startsWith('opsrt_'),
      },
    });
  }
  uciRules.sort((a, b) => a.order - b.order);

  return {
    nikki,
    subscriptions: subscriptions.map((entry) => entry.item),
    profileFiles,
    uciRules: uciRules.map((entry) => entry.item),
  };
}

function parseRuntimeConfig(raw: unknown): ClashRuntimeConfig {
  const cfg = asRecord(raw);
  const tunRaw = asRecord(cfg.tun);
  const hasTun = Object.keys(tunRaw).length > 0;
  return {
    mode: asClashMode(cfg.mode),
    logLevel: asClashLogLevel(cfg['log-level']),
    allowLan: typeof cfg['allow-lan'] === 'boolean' ? cfg['allow-lan'] : null,
    ipv6: typeof cfg.ipv6 === 'boolean' ? cfg.ipv6 : null,
    mixedPort: asNumber(cfg['mixed-port']),
    httpPort: asNumber(cfg.port),
    socksPort: asNumber(cfg['socks-port']),
    redirPort: asNumber(cfg['redir-port']),
    tproxyPort: asNumber(cfg['tproxy-port']),
    findProcessMode: asOptionalText(cfg['find-process-mode']),
    tun: hasTun
      ? {
        enable: Boolean(tunRaw.enable),
        stack: asOptionalText(tunRaw.stack),
        device: asOptionalText(tunRaw.device),
      }
      : null,
  };
}

function extractLatestDelay(item: Record<string, unknown>): {
  delay: number | null;
  checkedAt: number | null;
  history: Array<{ time: string; delay: number }>;
} {
  const historyRaw = Array.isArray(item.history) ? item.history : [];
  const history: Array<{ time: string; delay: number }> = [];
  for (const point of historyRaw) {
    const rec = asRecord(point);
    const d = asNumber(rec.delay);
    const t = asText(rec.time);
    if (d !== null && d >= 0) history.push({ time: t, delay: Math.round(d) });
  }
  const latest = history.at(-1);
  if (latest && latest.delay > 0) {
    return {
      delay: latest.delay,
      checkedAt: parseTimestamp(latest.time),
      history: history.slice(-6),
    };
  }
  // Mihomo 也可能将按 URL 测速结果存放在 extra 字段中
  const extra = asRecord(item.extra);
  for (const entry of Object.values(extra)) {
    const extraHistory = Array.isArray(asRecord(entry).history) ? (asRecord(entry).history as unknown[]) : [];
    const last = asRecord(extraHistory.at(-1));
    const d = asNumber(last.delay);
    if (d !== null && d > 0) {
      return {
        delay: Math.round(d),
        checkedAt: parseTimestamp(last.time),
        history: history.slice(-6),
      };
    }
  }
  return {
    delay: null,
    checkedAt: latest ? parseTimestamp(latest.time) : null,
    history: history.slice(-6),
  };
}

function parseProxiesAndGroups(
  proxiesPayload: unknown,
  groupEndpointPayload: unknown,
): { groups: ClashProxyGroup[]; nodes: ClashProxyNode[] } {
  const proxiesMap = asRecord(asRecord(proxiesPayload).proxies);
  const rawByName = new Map<string, Record<string, unknown>>();
  const nodes: ClashProxyNode[] = [];

  for (const [key, raw] of Object.entries(proxiesMap)) {
    const item = asRecord(raw);
    const name = asText(item.name) || key;
    if (!name) continue;
    rawByName.set(name, item);
    const isGroup = Array.isArray(item.all);
    const { delay: latestDelay, checkedAt, history } = extractLatestDelay(item);
    nodes.push({
      name,
      type: asText(item.type) || 'Unknown',
      alive: typeof item.alive === 'boolean' ? item.alive : null,
      udp: typeof item.udp === 'boolean' ? item.udp : null,
      xudp: typeof item.xudp === 'boolean' ? item.xudp : null,
      tfo: typeof item.tfo === 'boolean' ? item.tfo : null,
      delay: latestDelay,
      checkedAt,
      isGroup,
      hidden: Boolean(item.hidden),
      history,
    });
  }

  const nodeByName = new Map(nodes.map((node) => [node.name, node]));

  const resolveLeaf = (startName: string): { node: string | null; delay: number | null } => {
    const visited = new Set<string>();
    let current = startName;
    while (current && !visited.has(current)) {
      visited.add(current);
      const raw = rawByName.get(current);
      if (!raw) break;
      const next = asText(raw.now);
      if (Array.isArray(raw.all) && next) {
        current = next;
        continue;
      }
      return { node: current, delay: nodeByName.get(current)?.delay ?? null };
    }
    return { node: current || null, delay: current ? (nodeByName.get(current)?.delay ?? null) : null };
  };

  // 保持配置文件中的策略组顺序：优先 /group 接口顺序，其次 GLOBAL.all 顺序
  const orderedNames: string[] = [];
  const seen = new Set<string>();
  const groupList = Array.isArray(asRecord(groupEndpointPayload).proxies)
    ? (asRecord(groupEndpointPayload).proxies as unknown[])
    : [];
  for (const item of groupList) {
    const name = asText(asRecord(item).name);
    if (name && rawByName.has(name) && !seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  }
  const globalAll = Array.isArray(rawByName.get('GLOBAL')?.all)
    ? (rawByName.get('GLOBAL')!.all as unknown[]).map(asText).filter(Boolean)
    : [];
  for (const name of globalAll) {
    const raw = rawByName.get(name);
    if (raw && Array.isArray(raw.all) && !seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  }
  for (const [name, raw] of rawByName) {
    if (Array.isArray(raw.all) && !seen.has(name)) {
      seen.add(name);
      orderedNames.push(name);
    }
  }

  const groups: ClashProxyGroup[] = orderedNames.map((name) => {
    const raw = rawByName.get(name)!;
    const type = asText(raw.type) || 'Selector';
    const all = Array.isArray(raw.all) ? raw.all.map(asText).filter(Boolean) : [];
    const now = asText(raw.now);
    const fixed = asOptionalText(raw.fixed);
    const { delay: latestDelay, checkedAt } = extractLatestDelay(raw);
    const resolved = now ? resolveLeaf(now) : { node: null, delay: null };
    let aliveCount = 0;
    for (const member of all) {
      const m = nodeByName.get(member);
      if (m && (m.alive === true || (m.delay !== null && m.delay > 0))) aliveCount++;
    }
    return {
      name,
      type,
      now,
      resolvedNode: resolved.node,
      resolvedDelay: resolved.delay,
      selectable: SELECTABLE_GROUP_TYPES.has(type) || (GROUP_TYPES.has(type) && type !== 'LoadBalance' && type !== 'Relay'),
      fixed,
      all,
      alive: typeof raw.alive === 'boolean' ? raw.alive : null,
      delay: latestDelay,
      checkedAt,
      hidden: Boolean(raw.hidden),
      icon: asOptionalText(raw.icon),
      testUrl: asOptionalText(raw.testUrl),
      aliveCount,
      totalCount: all.length,
    };
  });

  // 将 GLOBAL 放至策略组末尾，常用自定义策略组在前
  groups.sort((a, b) => {
    if (a.name === 'GLOBAL' && b.name !== 'GLOBAL') return 1;
    if (b.name === 'GLOBAL' && a.name !== 'GLOBAL') return -1;
    return 0;
  });

  return { groups, nodes };
}

function parseProxyProviders(payload: unknown): ClashProxyProviderItem[] {
  const providers = asRecord(asRecord(payload).providers);
  const list: ClashProxyProviderItem[] = [];
  for (const [key, raw] of Object.entries(providers)) {
    const item = asRecord(raw);
    const name = asText(item.name) || key;
    const vehicleType = asText(item.vehicleType) || 'Unknown';
    if (!name || vehicleType === 'Compatible') continue;
    const rawProxies = Array.isArray(item.proxies) ? item.proxies : [];
    const proxies = rawProxies.map((proxyRaw) => {
      const p = asRecord(proxyRaw);
      const { delay: latestDelay } = extractLatestDelay(p);
      return {
        name: asText(p.name),
        type: asText(p.type) || 'Unknown',
        alive: typeof p.alive === 'boolean' ? p.alive : null,
        delay: latestDelay,
      };
    }).filter((p) => p.name);

    const subInfo = asRecord(item.subscriptionInfo);
    const hasSubInfo = ['Upload', 'Download', 'Total', 'Expire'].some((k) => subInfo[k] !== undefined);
    let subscriptionInfo: ClashSubscriptionTrafficInfo | null = null;
    if (hasSubInfo) {
      const upload = asNumber(subInfo.Upload);
      const download = asNumber(subInfo.Download);
      const total = asNumber(subInfo.Total);
      const used = upload !== null && download !== null ? upload + download : null;
      const available = total !== null && used !== null ? Math.max(0, total - used) : null;
      subscriptionInfo = {
        upload,
        download,
        used,
        total,
        available,
        expire: parseTimestamp(subInfo.Expire),
      };
    }

    list.push({
      name,
      vehicleType,
      updatedAt: asOptionalText(item.updatedAt),
      nodeCount: proxies.length,
      aliveCount: proxies.filter((p) => p.alive === true || (p.delay !== null && p.delay > 0)).length,
      testUrl: asOptionalText(item.testUrl),
      subscriptionInfo,
      proxies,
    });
  }
  list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return list;
}

function parseRuleProviders(payload: unknown): ClashRuleProviderItem[] {
  const providers = asRecord(asRecord(payload).providers);
  const list: ClashRuleProviderItem[] = [];
  for (const [key, raw] of Object.entries(providers)) {
    const item = asRecord(raw);
    const name = asText(item.name) || key;
    if (!name) continue;
    list.push({
      name,
      behavior: asText(item.behavior) || 'classical',
      format: asText(item.format) || 'yaml',
      vehicleType: asText(item.vehicleType) || 'HTTP',
      ruleCount: asNumber(item.ruleCount) ?? 0,
      updatedAt: asOptionalText(item.updatedAt),
    });
  }
  list.sort((a, b) => b.ruleCount - a.ruleCount || a.name.localeCompare(b.name, 'zh-CN'));
  return list;
}

function parseRulesList(payload: unknown): ClashRuleItem[] {
  const rawRules = Array.isArray(asRecord(payload).rules) ? (asRecord(payload).rules as unknown[]) : [];
  return rawRules.map((raw, index) => {
    const item = asRecord(raw);
    const extra = asRecord(item.extra);
    return {
      index: index + 1,
      type: asText(item.type) || 'UNKNOWN',
      payload: asText(item.payload),
      proxy: asText(item.proxy) || 'DIRECT',
      size: asNumber(item.size),
      disabled: Boolean(extra.disabled),
      hitCount: asNumber(extra.hitCount),
      hitAt: asOptionalText(extra.hitAt),
      missCount: asNumber(extra.missCount),
      missAt: asOptionalText(extra.missAt),
    };
  });
}

function summarizeRules(rules: ClashRuleItem[]): {
  typeCounts: Array<{ type: string; count: number }>;
  proxyCounts: Array<{ proxy: string; count: number }>;
} {
  const byType = new Map<string, number>();
  const byProxy = new Map<string, number>();
  for (const rule of rules) {
    byType.set(rule.type, (byType.get(rule.type) ?? 0) + 1);
    byProxy.set(rule.proxy, (byProxy.get(rule.proxy) ?? 0) + 1);
  }
  const typeCounts = [...byType.entries()]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const proxyCounts = [...byProxy.entries()]
    .map(([proxy, count]) => ({ proxy, count }))
    .sort((a, b) => b.count - a.count || a.proxy.localeCompare(b.proxy, 'zh-CN'));
  return { typeCounts, proxyCounts };
}

async function readNikkiUciSnapshot(): Promise<{
  nikki: NikkiServiceMeta;
  subscriptions: NikkiSubscriptionItem[];
  profileFiles: NikkiProfileFile[];
  uciRules: NikkiCustomRuleItem[];
  warnings: string[];
}> {
  const warnings: string[] = [];
  const raw = await executeOpenWrtUbus(async (call, _state, batchCall) => {
    const [configRes, mixinRes, subscriptionRes, ruleRes] = await batchCall([
      { object: 'uci', method: 'get', args: { config: 'nikki', section: 'config' }, allowErrorCodes: [4] },
      { object: 'uci', method: 'get', args: { config: 'nikki', section: 'mixin' }, allowErrorCodes: [4] },
      { object: 'uci', method: 'get', args: { config: 'nikki', type: 'subscription' }, allowErrorCodes: [4] },
      { object: 'uci', method: 'get', args: { config: 'nikki', type: 'rule' }, allowErrorCodes: [4] },
    ]);
    const [versionRes, filesRes] = await Promise.all([
      call({ object: 'luci.nikki', method: 'version' }).catch(() => ({} as Record<string, unknown>)),
      call({ object: 'file', method: 'list', args: { path: NIKKI_PROFILES_DIR }, allowErrorCodes: [4] })
        .catch(() => {
          warnings.push('路由器未开放本地配置目录读取权限，仅展示 UCI 订阅配置');
          return {} as Record<string, unknown>;
        }),
    ]);
    return {
      configSection: asRecord(configRes.values),
      mixinSection: asRecord(mixinRes.values),
      subscriptionValues: asRecord(subscriptionRes.values),
      ruleValues: asRecord(ruleRes.values),
      versionInfo: versionRes,
      profileFilesRaw: Array.isArray(filesRes.entries) ? filesRes.entries : [],
    };
  });

  const parsed = parseNikkiUciState(raw);
  return { ...parsed, warnings };
}

async function readMihomoRulesCached(forceRefresh = false): Promise<ClashRuleItem[]> {
  if (forceRefresh) invalidateNetDashCache(RULES_CACHE_KEY);
  return getNetDashCachedResult(RULES_CACHE_KEY, RULES_CACHE_TTL_MS, async () => {
    const res = await mihomoFetch<Record<string, unknown>>('/rules', { timeoutMs: 8000 });
    return parseRulesList(res.data);
  });
}

/** 读取 Nikki / Mihomo 完整管控快照（单来源故障时降级保留另一部分）。 */
export async function getClashOverview(canWrite = false): Promise<ClashOverviewSnapshot> {
  await ensureOpenWrtSource();
  const warnings: string[] = [];

  const uciSnapshot = await readNikkiUciSnapshot();
  warnings.push(...uciSnapshot.warnings);

  let controllerReachable = false;
  let mihomoVersion: string | null = null;
  let mihomoMeta: boolean | null = null;
  let runtime: ClashRuntimeConfig = {
    mode: null,
    logLevel: null,
    allowLan: null,
    ipv6: null,
    mixedPort: null,
    httpPort: null,
    socksPort: null,
    redirPort: null,
    tproxyPort: null,
    findProcessMode: null,
    tun: null,
  };
  let groups: ClashProxyGroup[] = [];
  let nodes: ClashProxyNode[] = [];
  let proxyProviders: ClashProxyProviderItem[] = [];
  let ruleProviders: ClashRuleProviderItem[] = [];
  let rulesList: ClashRuleItem[] = [];

  try {
    const [versionRes, configsRes, proxiesRes, groupRes, proxyProvidersRes, ruleProvidersRes, rulesRes] =
      await Promise.all([
        mihomoFetch<Record<string, unknown>>('/version', { timeoutMs: 4000 }).catch(() => ({ status: 0, data: null })),
        mihomoFetch<Record<string, unknown>>('/configs', { timeoutMs: 4000 }),
        mihomoFetch<Record<string, unknown>>('/proxies', { timeoutMs: 6000 }),
        mihomoFetch<Record<string, unknown>>('/group', { timeoutMs: 5000 }).catch(() => ({ status: 0, data: null })),
        mihomoFetch<Record<string, unknown>>('/providers/proxies', { timeoutMs: 6000 }).catch(() => ({ status: 0, data: null })),
        mihomoFetch<Record<string, unknown>>('/providers/rules', { timeoutMs: 6000 }).catch(() => ({ status: 0, data: null })),
        readMihomoRulesCached().catch(() => [] as ClashRuleItem[]),
      ]);

    controllerReachable = true;
    const versionRec = asRecord(versionRes.data);
    mihomoVersion = asOptionalText(versionRec.version);
    mihomoMeta = typeof versionRec.meta === 'boolean' ? versionRec.meta : null;
    runtime = parseRuntimeConfig(configsRes.data);
    const parsedProxies = parseProxiesAndGroups(proxiesRes.data, groupRes.data);
    groups = parsedProxies.groups;
    nodes = parsedProxies.nodes;
    proxyProviders = parseProxyProviders(proxyProvidersRes.data);
    ruleProviders = parseRuleProviders(ruleProvidersRes.data);
    rulesList = rulesRes;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Mihomo 控制器暂不可达';
    warnings.push(`${reason}；仍可查看 Nikki UCI 订阅与配置并尝试重载恢复`);
  }

  const { typeCounts, proxyCounts } = summarizeRules(rulesList);

  return {
    sampledAt: Date.now(),
    canWrite,
    controllerReachable,
    mihomoVersion,
    mihomoMeta,
    runtime,
    nikki: uciSnapshot.nikki,
    groups,
    nodes,
    subscriptions: uciSnapshot.subscriptions,
    profileFiles: uciSnapshot.profileFiles,
    proxyProviders,
    ruleProviders,
    uciRules: uciSnapshot.uciRules,
    rulesSummary: {
      total: rulesList.length,
      providerTotal: ruleProviders.reduce((sum, item) => sum + item.ruleCount, 0),
      uciRuleCount: uciSnapshot.uciRules.length,
      topTypes: typeCounts.slice(0, 12),
      topProxies: proxyCounts.slice(0, 12),
    },
    warnings,
  };
}

export interface ClashRulesQuery {
  query?: string;
  type?: string;
  proxy?: string;
  offset?: number;
  limit?: number;
  refresh?: boolean;
}

/** 分页筛选 Mihomo 生效分流规则、规则集与 Nikki UCI 自定义规则。 */
export async function getClashRules(params: ClashRulesQuery = {}): Promise<ClashRulesResponse> {
  await ensureOpenWrtSource();
  const warnings: string[] = [];
  const offset = Math.max(0, Math.floor(params.offset ?? 0));
  const limit = Math.min(200, Math.max(1, Math.floor(params.limit ?? 100)));
  const search = (params.query ?? '').trim().toLowerCase();
  const typeFilter = (params.type ?? '').trim();
  const proxyFilter = (params.proxy ?? '').trim();

  const [uciSnapshot, liveResult] = await Promise.all([
    readNikkiUciSnapshot(),
    Promise.all([
      readMihomoRulesCached(Boolean(params.refresh)),
      mihomoFetch<Record<string, unknown>>('/providers/rules', { timeoutMs: 6000 })
        .then((res) => parseRuleProviders(res.data))
        .catch(() => [] as ClashRuleProviderItem[]),
    ])
      .then(([rules, providers]) => ({ ok: true as const, rules, providers }))
      .catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : 'Mihomo 规则列表不可用',
        rules: [] as ClashRuleItem[],
        providers: [] as ClashRuleProviderItem[],
      })),
  ]);

  warnings.push(...uciSnapshot.warnings);
  if (!liveResult.ok) warnings.push(liveResult.error);

  const { typeCounts, proxyCounts } = summarizeRules(liveResult.rules);
  const filtered = liveResult.rules.filter((rule) => {
    if (typeFilter && rule.type !== typeFilter) return false;
    if (proxyFilter && rule.proxy !== proxyFilter) return false;
    if (!search) return true;
    return (
      rule.payload.toLowerCase().includes(search)
      || rule.proxy.toLowerCase().includes(search)
      || rule.type.toLowerCase().includes(search)
    );
  });

  return {
    sampledAt: Date.now(),
    controllerReachable: liveResult.ok,
    total: liveResult.rules.length,
    filtered: filtered.length,
    offset,
    limit,
    items: filtered.slice(offset, offset + limit),
    typeCounts,
    proxyCounts,
    providers: liveResult.providers,
    uciRulesEnabled: uciSnapshot.nikki.uciRulesEnabled,
    uciRules: uciSnapshot.uciRules,
    warnings,
  };
}

/** 策略组节点切换：先校验组和成员存在性，再写入并回读核验。 */
export async function selectClashProxy(input: { group: string; proxy: string }): Promise<ClashSelectProxyResult> {
  await ensureOpenWrtSource();
  const groupName = validateSafeIdentifier(input.group, '策略组名称');
  const targetProxy = validateSafeIdentifier(input.proxy, '目标节点名称');

  return enqueueClashWrite(async () => {
    const { data } = await mihomoFetch<Record<string, unknown>>('/proxies', { timeoutMs: 6000 });
    const proxiesMap = asRecord(asRecord(data).proxies);
    const groupRaw = asRecord(proxiesMap[groupName]);
    if (!Object.keys(groupRaw).length || !Array.isArray(groupRaw.all)) {
      throw new Error(`策略组「${groupName}」不存在`);
    }
    const groupType = asText(groupRaw.type);
    if (!SELECTABLE_GROUP_TYPES.has(groupType)) {
      throw new Error(`策略组「${groupName}」类型为 ${groupType}，不支持手动切换节点`);
    }
    const members = groupRaw.all.map(asText);
    if (!members.includes(targetProxy)) {
      throw new Error(`节点「${targetProxy}」不在策略组「${groupName}」的候选列表中`);
    }
    const previous = asText(groupRaw.now);

    await mihomoFetch(`/proxies/${encodeURIComponent(groupName)}`, {
      method: 'PUT',
      body: { name: targetProxy },
      timeoutMs: 6000,
    });

    const verifyRes = await mihomoFetch<Record<string, unknown>>(
      `/proxies/${encodeURIComponent(groupName)}`,
      { timeoutMs: 5000 },
    );
    const verifiedGroup = asRecord(verifyRes.data);
    const current = asText(verifiedGroup.now);
    const fixed = asOptionalText(verifiedGroup.fixed);
    const verified = current === targetProxy || fixed === targetProxy;
    if (!verified) {
      throw new Error(`节点切换后回读不一致：期望「${targetProxy}」，当前为「${current || '未知'}」`);
    }

    invalidateClashCaches(false);
    return { group: groupName, previous, current, fixed, verified };
  });
}

/** 解除 URLTest / Fallback 策略组的手动固定节点，恢复自动择优。 */
export async function unpinClashGroup(groupInput: string): Promise<{ group: string; current: string; fixed: string | null }> {
  await ensureOpenWrtSource();
  const groupName = validateSafeIdentifier(groupInput, '策略组名称');

  return enqueueClashWrite(async () => {
    await mihomoFetch(`/proxies/${encodeURIComponent(groupName)}`, {
      method: 'DELETE',
      timeoutMs: 6000,
    });
    const verifyRes = await mihomoFetch<Record<string, unknown>>(
      `/proxies/${encodeURIComponent(groupName)}`,
      { timeoutMs: 5000 },
    );
    const rec = asRecord(verifyRes.data);
    invalidateClashCaches(false);
    return {
      group: groupName,
      current: asText(rec.now),
      fixed: asOptionalText(rec.fixed),
    };
  });
}

/** 切换 Mihomo 运行模式（rule / global / direct），支持热生效与 UCI 持久化。 */
export async function setClashMode(input: {
  mode: ClashMode;
  persistToUci?: boolean;
}): Promise<ClashSetModeResult> {
  await ensureOpenWrtSource();
  if (!CLASH_MODES.includes(input.mode)) {
    throw new Error('运行模式仅支持 rule、global 或 direct');
  }
  const persistToUci = input.persistToUci ?? true;

  return enqueueClashWrite(async () => {
    const before = await mihomoFetch<Record<string, unknown>>('/configs', { timeoutMs: 5000 });
    const previousMode = asClashMode(asRecord(before.data).mode);

    await mihomoFetch('/configs', {
      method: 'PATCH',
      body: { mode: input.mode },
      timeoutMs: 6000,
    });

    const after = await mihomoFetch<Record<string, unknown>>('/configs', { timeoutMs: 5000 });
    const actualMode = asClashMode(asRecord(after.data).mode);
    if (actualMode !== input.mode) {
      throw new Error(`运行模式切换回读校验失败：当前仍为 ${actualMode ?? '未知'}`);
    }

    let uciPersisted = false;
    let warning: string | null = null;
    if (persistToUci) {
      try {
        await executeOpenWrtUbus(async (call) => {
          await assertNoPendingNikkiUciChanges(call);
          await call({
            object: 'uci',
            method: 'set',
            args: { config: 'nikki', section: 'mixin', values: { mode: input.mode } },
          });
          await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
        });
        uciPersisted = true;
      } catch (error) {
        warning = `实时运行模式已切换，但持久化到 Nikki UCI 失败：${error instanceof Error ? error.message : '未知错误'}`;
      }
    }

    invalidateClashCaches(false);
    return {
      previousMode,
      mode: actualMode,
      verified: true,
      uciPersisted,
      warning,
    };
  });
}

/** 切换 Mihomo 日志级别，可选持久化至 Nikki UCI。 */
export async function setClashLogLevel(input: {
  logLevel: ClashLogLevel;
  persistToUci?: boolean;
}): Promise<{ logLevel: ClashLogLevel; uciPersisted: boolean; warning: string | null }> {
  await ensureOpenWrtSource();
  if (!CLASH_LOG_LEVELS.includes(input.logLevel)) {
    throw new Error('日志级别无效');
  }
  const persistToUci = input.persistToUci ?? true;

  return enqueueClashWrite(async () => {
    await mihomoFetch('/configs', {
      method: 'PATCH',
      body: { 'log-level': input.logLevel },
      timeoutMs: 6000,
    });
    const after = await mihomoFetch<Record<string, unknown>>('/configs', { timeoutMs: 5000 });
    const actual = asClashLogLevel(asRecord(after.data)['log-level']);
    if (actual !== input.logLevel) {
      throw new Error('日志级别修改回读校验失败');
    }

    let uciPersisted = false;
    let warning: string | null = null;
    if (persistToUci) {
      try {
        await executeOpenWrtUbus(async (call) => {
          await assertNoPendingNikkiUciChanges(call);
          await call({
            object: 'uci',
            method: 'set',
            args: { config: 'nikki', section: 'mixin', values: { log_level: input.logLevel } },
          });
          await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
        });
        uciPersisted = true;
      } catch (error) {
        warning = `实时日志级别已更新，但写入 Nikki UCI 失败：${error instanceof Error ? error.message : '未知错误'}`;
      }
    }
    invalidateClashCaches(false);
    return { logLevel: actual, uciPersisted, warning };
  });
}

function normalizeDelayTestParams(urlInput?: string, timeoutInput?: number): { url: string; timeoutMs: number } {
  const url = urlInput?.trim()
    ? validatePublicHttpUrl(urlInput.trim(), '测速地址')
    : DEFAULT_CLASH_TEST_URL;
  const rawTimeout = timeoutInput ?? DEFAULT_CLASH_TEST_TIMEOUT_MS;
  const timeoutMs = Math.min(15_000, Math.max(1000, Math.round(rawTimeout)));
  return { url, timeoutMs };
}

/** 单个代理节点实时延迟测速。 */
export async function testClashProxyDelay(input: {
  name: string;
  url?: string;
  timeoutMs?: number;
}): Promise<ClashProxyDelayResult> {
  await ensureOpenWrtSource();
  const name = validateSafeIdentifier(input.name, '节点名称');
  const { url, timeoutMs } = normalizeDelayTestParams(input.url, input.timeoutMs);
  const testedAt = Date.now();

  try {
    const query = new URLSearchParams({ url, timeout: String(timeoutMs) });
    const { status, data } = await mihomoFetch<Record<string, unknown>>(
      `/proxies/${encodeURIComponent(name)}/delay?${query.toString()}`,
      { timeoutMs: timeoutMs + 3500, allowStatus: [408, 500, 503, 504] },
    );
    const delayMs = asNumber(asRecord(data).delay);
    invalidateNetDashCache('netdash:proxy-health');
    if (status >= 200 && status < 300 && delayMs !== null && delayMs > 0) {
      return {
        name,
        url,
        timeoutMs,
        reachable: true,
        delay: Math.round(delayMs),
        testedAt,
        error: null,
      };
    }
    const reason = asText(asRecord(data).message) || '节点测速超时或不可达';
    return { name, url, timeoutMs, reachable: false, delay: null, testedAt, error: reason };
  } catch (error) {
    return {
      name,
      url,
      timeoutMs,
      reachable: false,
      delay: null,
      testedAt,
      error: error instanceof Error ? error.message : '节点测速失败',
    };
  }
}

/** 策略组全量节点并发延迟测速。 */
export async function testClashGroupDelay(input: {
  group: string;
  url?: string;
  timeoutMs?: number;
}): Promise<ClashGroupDelayResult> {
  await ensureOpenWrtSource();
  const group = validateSafeIdentifier(input.group, '策略组名称');
  const { url, timeoutMs } = normalizeDelayTestParams(input.url, input.timeoutMs);

  const proxiesRes = await mihomoFetch<Record<string, unknown>>('/proxies', { timeoutMs: 5000 });
  const groupRaw = asRecord(asRecord(asRecord(proxiesRes.data).proxies)[group]);
  if (!Object.keys(groupRaw).length || !Array.isArray(groupRaw.all)) {
    throw new Error(`策略组「${group}」不存在`);
  }

  const query = new URLSearchParams({ url, timeout: String(timeoutMs) });
  const { status, data } = await mihomoFetch<Record<string, unknown>>(
    `/group/${encodeURIComponent(group)}/delay?${query.toString()}`,
    { timeoutMs: timeoutMs + 6000, allowStatus: [408, 503, 504] },
  );

  const delays: Record<string, number> = {};
  let fastest: { name: string; delay: number } | null = null;
  if (status >= 200 && status < 300 && data && typeof data === 'object') {
    for (const [nodeName, rawDelay] of Object.entries(data)) {
      const num = asNumber(rawDelay);
      if (num !== null && num > 0) {
        const rounded = Math.round(num);
        delays[nodeName] = rounded;
        if (!fastest || rounded < fastest.delay) {
          fastest = { name: nodeName, delay: rounded };
        }
      }
    }
  }

  invalidateNetDashCache('netdash:proxy-health');
  return {
    group,
    url,
    timeoutMs,
    testedCount: groupRaw.all.length,
    reachableCount: Object.keys(delays).length,
    delays,
    fastest,
    testedAt: Date.now(),
  };
}

/** 更新 Mihomo 代理提供者（Proxy Provider 订阅），可选完成后触发健康检查。 */
export async function updateClashProxyProvider(input: {
  name: string;
  healthcheck?: boolean;
}): Promise<{ provider: ClashProxyProviderItem | null; message: string }> {
  await ensureOpenWrtSource();
  const name = validateSafeIdentifier(input.name, '代理提供者名称');

  return enqueueClashWrite(async () => {
    const existing = await mihomoFetch<Record<string, unknown>>('/providers/proxies', { timeoutMs: 6000 });
    const providers = parseProxyProviders(existing.data);
    const matched = providers.find((item) => item.name === name);
    if (!matched) {
      throw new Error(`代理提供者「${name}」不存在或不支持远程更新`);
    }

    await mihomoFetch(`/providers/proxies/${encodeURIComponent(name)}`, {
      method: 'PUT',
      timeoutMs: 30_000,
    });

    if (input.healthcheck) {
      await mihomoFetch(`/providers/proxies/${encodeURIComponent(name)}/healthcheck`, {
        method: 'GET',
        timeoutMs: 20_000,
      }).catch(() => undefined);
    }

    const refreshed = await mihomoFetch<Record<string, unknown>>('/providers/proxies', { timeoutMs: 6000 });
    const updated = parseProxyProviders(refreshed.data).find((item) => item.name === name) ?? null;
    invalidateClashCaches(false);
    return {
      provider: updated,
      message: updated
        ? `代理提供者「${name}」已更新，当前 ${updated.nodeCount} 个节点`
        : `代理提供者「${name}」更新完成`,
    };
  });
}

/** 对 Mihomo 代理提供者执行节点健康检查测速。 */
export async function healthcheckClashProxyProvider(nameInput: string): Promise<{
  provider: ClashProxyProviderItem | null;
  message: string;
}> {
  await ensureOpenWrtSource();
  const name = validateSafeIdentifier(nameInput, '代理提供者名称');

  const existing = await mihomoFetch<Record<string, unknown>>('/providers/proxies', { timeoutMs: 6000 });
  const providers = parseProxyProviders(existing.data);
  if (!providers.some((item) => item.name === name)) {
    throw new Error(`代理提供者「${name}」不存在`);
  }

  await mihomoFetch(`/providers/proxies/${encodeURIComponent(name)}/healthcheck`, {
    method: 'GET',
    timeoutMs: 25_000,
  });

  const refreshed = await mihomoFetch<Record<string, unknown>>('/providers/proxies', { timeoutMs: 6000 });
  const updated = parseProxyProviders(refreshed.data).find((item) => item.name === name) ?? null;
  invalidateNetDashCache('netdash:proxy-health');
  return {
    provider: updated,
    message: updated
      ? `代理提供者「${name}」测速完成，${updated.aliveCount}/${updated.nodeCount} 节点可用`
      : `代理提供者「${name}」测速完成`,
  };
}

/** 更新 Mihomo 规则集提供者（Rule Provider）。 */
export async function updateClashRuleProvider(nameInput: string): Promise<{
  provider: ClashRuleProviderItem | null;
  message: string;
}> {
  await ensureOpenWrtSource();
  const name = validateSafeIdentifier(nameInput, '规则集名称');

  return enqueueClashWrite(async () => {
    const existing = await mihomoFetch<Record<string, unknown>>('/providers/rules', { timeoutMs: 6000 });
    if (!parseRuleProviders(existing.data).some((item) => item.name === name)) {
      throw new Error(`规则集「${name}」不存在`);
    }

    await mihomoFetch(`/providers/rules/${encodeURIComponent(name)}`, {
      method: 'PUT',
      timeoutMs: 30_000,
    });

    const refreshed = await mihomoFetch<Record<string, unknown>>('/providers/rules', { timeoutMs: 6000 });
    const updated = parseRuleProviders(refreshed.data).find((item) => item.name === name) ?? null;
    invalidateClashCaches(false);
    return {
      provider: updated,
      message: updated
        ? `规则集「${name}」已更新（${updated.ruleCount} 条规则）`
        : `规则集「${name}」已更新`,
    };
  });
}

/** 预检当前运行配置（执行 mihomo -t 及激活配置核对，只读无副作用）。 */
export async function validateClashConfig(): Promise<ClashConfigValidationResult> {
  await ensureOpenWrtSource();
  const checkedAt = Date.now();
  const details: string[] = [];

  const uciSnapshot = await readNikkiUciSnapshot();
  const activeProfile = uciSnapshot.nikki.activeProfile;
  let activeProfileValid = false;
  if (activeProfile?.startsWith('subscription:')) {
    const id = activeProfile.slice('subscription:'.length);
    activeProfileValid = uciSnapshot.subscriptions.some((sub) => sub.id === id);
    details.push(activeProfileValid ? `激活订阅 ${id} 存在于 UCI 配置中` : `警告：激活订阅 ${id} 在 UCI 中未找到`);
  } else if (activeProfile?.startsWith('file:')) {
    const name = activeProfile.slice('file:'.length);
    activeProfileValid = uciSnapshot.profileFiles.length === 0 || uciSnapshot.profileFiles.some((f) => f.name === name);
    details.push(activeProfileValid ? `激活本地配置 ${name}` : `警告：本地配置文件 ${name} 未找到`);
  } else {
    details.push('未设置激活配置文件（nikki.config.profile）');
  }

  let controllerReachable = false;
  try {
    const cfg = await mihomoFetch<Record<string, unknown>>('/configs', { timeoutMs: 4000 });
    controllerReachable = Boolean(asClashMode(asRecord(cfg.data).mode));
    details.push(controllerReachable ? 'Mihomo 控制器响应正常' : 'Mihomo 控制器返回异常配置结构');
  } catch {
    details.push('Mihomo 控制器当前未响应');
  }

  try {
    const execRes = await executeOpenWrtUbus((call) => call({
      object: 'file',
      method: 'exec',
      args: {
        command: '/usr/bin/mihomo',
        params: ['-t', '-d', NIKKI_RUN_DIR, '-f', NIKKI_RUN_CONFIG_PATH],
      },
      timeoutMs: 12_000,
    }));
    const code = asNumber(execRes.code) ?? 1;
    const output = `${asText(execRes.stdout)}\n${asText(execRes.stderr)}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(-8);
    details.push(...output);
    const valid = code === 0;
    return {
      checked: true,
      valid,
      controllerReachable,
      activeProfile,
      activeProfileValid,
      summary: valid ? 'mihomo -t 配置语法校验通过' : 'mihomo -t 校验未通过，已阻止不安全重载',
      details,
      checkedAt,
    };
  } catch (error) {
    const code = error instanceof Error && 'ubusCode' in error ? (error as { ubusCode?: number }).ubusCode : undefined;
    if (code === 6 || code === 4) {
      details.push('路由器 rpcd 未授权执行 mihomo -t，重载时将依赖 Nikki 内置 test_profile 校验');
      return {
        checked: false,
        valid: activeProfileValid,
        unsupportedByAcl: true,
        controllerReachable,
        activeProfile,
        activeProfileValid,
        summary: '路由器未开放命令行预检权限，已跳过命令行校验（Nikki 重载自带配置校验）',
        details,
        checkedAt,
      };
    }
    throw new Error(error instanceof Error ? error.message : '配置预检执行失败');
  }
}

/**
 * 配置重载：
 * - hot: Mihomo 热重载（PUT /configs?force=true），可选先执行 mihomo -t 预检；
 * - nikki-reload: OpenWrt rc.init nikki reload，重新合成订阅与 Mixin 并等待控制器恢复；
 * - nikki-restart: OpenWrt rc.init nikki restart，完整重启服务并等待控制器恢复。
 */
export async function reloadClashConfig(input: {
  strategy: ClashReloadStrategy;
  validateFirst?: boolean;
}): Promise<ClashReloadResult> {
  await ensureOpenWrtSource();
  const startedAt = Date.now();
  const validateFirst = input.validateFirst ?? true;

  return enqueueClashWrite(async () => {
    let validated = false;
    if (input.strategy === 'hot') {
      if (validateFirst) {
        const check = await validateClashConfig();
        validated = check.checked && check.valid;
        if (check.checked && !check.valid) {
          throw new Error(`配置预检失败，已中止热重载：${check.details.at(-1) || check.summary}`);
        }
      }
      await mihomoFetch('/configs?force=true', {
        method: 'PUT',
        body: { path: NIKKI_RUN_CONFIG_PATH, payload: '' },
        timeoutMs: 15_000,
      });
      invalidateClashCaches(false);
      const health = await waitForMihomoReady(10_000);
      if (!health.ready) {
        throw new Error('Mihomo 热重载已下发，但控制器在 10 秒内未恢复正常响应');
      }
      return {
        strategy: 'hot',
        validated,
        controllerReady: true,
        mode: health.mode,
        groupCount: health.groupCount,
        durationMs: Date.now() - startedAt,
        message: 'Mihomo 配置已热重载并校验通过',
      };
    }

    const action = input.strategy === 'nikki-restart' ? 'restart' : 'reload';
    await executeOpenWrtUbus((call) => call({
      object: 'rc',
      method: 'init',
      args: { name: 'nikki', action },
      timeoutMs: action === 'restart' ? 35_000 : 30_000,
    }));

    invalidateClashCaches(true);
    const health = await waitForMihomoReady(18_000);
    if (!health.ready) {
      throw new Error(
        action === 'restart'
          ? 'Nikki 服务已重启，但 Mihomo 控制器在 18 秒内未恢复就绪，请检查配置与路由日志'
          : 'Nikki 服务已重载，但 Mihomo 控制器在 18 秒内未恢复就绪，请检查订阅或 Mixin 配置',
      );
    }

    return {
      strategy: input.strategy,
      validated: true,
      controllerReady: true,
      mode: health.mode,
      groupCount: health.groupCount,
      durationMs: Date.now() - startedAt,
      message: action === 'restart'
        ? 'Nikki 服务已完成重启，Mihomo 控制器已恢复就绪'
        : 'Nikki 已重新合成配置并完成重载，Mihomo 控制器运行正常',
    };
  });
}

/** 触发 Nikki 订阅拉取与校验（调用 luci.nikki.update_subscription）。 */
export async function updateNikkiSubscription(input: {
  sectionId: string;
  reloadAfter?: boolean;
}): Promise<{
  subscription: NikkiSubscriptionItem | null;
  reloaded: boolean;
  message: string;
}> {
  await ensureOpenWrtSource();
  const sectionId = validateSafeIdentifier(input.sectionId, '订阅标识', 64);
  if (!/^[a-zA-Z0-9_-]+$/.test(sectionId)) {
    throw new Error('订阅标识格式无效');
  }

  return enqueueClashWrite(async () => {
    const before = await readNikkiUciSnapshot();
    const target = before.subscriptions.find((sub) => sub.id === sectionId);
    if (!target) {
      throw new Error(`订阅「${sectionId}」不存在`);
    }

    const res = await executeOpenWrtUbus((call) => call({
      object: 'luci.nikki',
      method: 'update_subscription',
      args: { section_id: sectionId },
      timeoutMs: 45_000,
    }));
    if (res.success !== true) {
      throw new Error(`订阅「${target.name}」更新失败，请检查订阅地址连通性与 YAML 格式`);
    }

    let reloaded = false;
    if (input.reloadAfter && target.isActive) {
      await executeOpenWrtUbus((call) => call({
        object: 'rc',
        method: 'init',
        args: { name: 'nikki', action: 'reload' },
        timeoutMs: 30_000,
      }));
      invalidateClashCaches(true);
      const health = await waitForMihomoReady(16_000);
      if (!health.ready) {
        throw new Error(`订阅「${target.name}」已拉取，但重载后 Mihomo 控制器未能恢复就绪`);
      }
      reloaded = true;
    } else {
      invalidateClashCaches(false);
    }

    const after = await readNikkiUciSnapshot();
    const updated = after.subscriptions.find((sub) => sub.id === sectionId) ?? null;
    return {
      subscription: updated,
      reloaded,
      message: reloaded
        ? `订阅「${target.name}」已更新并完成 Nikki 重载`
        : `订阅「${target.name}」已更新完成`,
    };
  });
}

export interface SaveNikkiSubscriptionInput {
  sectionId?: string;
  name: string;
  url?: string;
  infoUrl?: string;
  userAgent: string;
  prefer: NikkiSubscriptionPrefer;
}

/** 新增或编辑 Nikki UCI 订阅（编辑时未提供 URL 则保留原有订阅链接，避免脱敏值覆盖真实链接）。 */
export async function saveNikkiSubscription(input: SaveNikkiSubscriptionInput): Promise<{
  sectionId: string;
  created: boolean;
  subscription: NikkiSubscriptionItem | null;
  message: string;
}> {
  await ensureOpenWrtSource();
  const name = validateSafeIdentifier(input.name, '订阅名称', 64);
  const userAgent = validateSafeIdentifier(input.userAgent || 'clash', 'User-Agent', 64);
  if (!/^[A-Za-z0-9._/\- ]+$/.test(userAgent)) {
    throw new Error('User-Agent 仅支持字母、数字、空格及 . _ / - 字符');
  }
  const prefer: NikkiSubscriptionPrefer = input.prefer === 'local' ? 'local' : 'remote';
  const sectionId = input.sectionId?.trim() || undefined;
  if (sectionId && !/^[a-zA-Z0-9_-]+$/.test(sectionId)) {
    throw new Error('订阅标识格式无效');
  }
  const validatedUrl = input.url?.trim() ? validatePublicHttpUrl(input.url, '订阅地址') : undefined;
  const validatedInfoUrl = input.infoUrl !== undefined
    ? (input.infoUrl.trim() ? validatePublicHttpUrl(input.infoUrl, '流量信息地址') : '')
    : undefined;

  if (!sectionId && !validatedUrl) {
    throw new Error('新增订阅必须填写有效的 HTTP(S) 订阅地址');
  }

  return enqueueClashWrite(async () => {
    let targetId = sectionId;
    await executeOpenWrtUbus(async (call) => {
      await assertNoPendingNikkiUciChanges(call);
      if (targetId) {
        const existing = await call({
          object: 'uci',
          method: 'get',
          args: { config: 'nikki', section: targetId },
          allowErrorCodes: [4],
        });
        const values = asRecord(existing.values);
        if (values['.type'] !== 'subscription') {
          throw new Error(`订阅「${targetId}」不存在`);
        }
        const updateValues: Record<string, string> = {
          name,
          user_agent: userAgent,
          prefer,
        };
        if (validatedUrl) updateValues.url = validatedUrl;
        if (validatedInfoUrl !== undefined && validatedInfoUrl !== '') {
          updateValues.info_url = validatedInfoUrl;
        }
        await call({
          object: 'uci',
          method: 'set',
          args: { config: 'nikki', section: targetId, values: updateValues },
        });
        if (validatedInfoUrl === '') {
          await call({
            object: 'uci',
            method: 'delete',
            args: { config: 'nikki', section: targetId, option: 'info_url' },
            allowErrorCodes: [4],
          });
        }
      } else {
        const values: Record<string, string> = {
          name,
          url: validatedUrl!,
          user_agent: userAgent,
          prefer,
        };
        if (validatedInfoUrl) values.info_url = validatedInfoUrl;
        const added = await call({
          object: 'uci',
          method: 'add',
          args: { config: 'nikki', type: 'subscription', values },
        });
        targetId = asText(added.section);
        if (!targetId) throw new Error('创建 Nikki 订阅失败');
      }
      await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
    });

    invalidateClashCaches(false);
    const after = await readNikkiUciSnapshot();
    const saved = after.subscriptions.find((sub) => sub.id === targetId) ?? null;
    return {
      sectionId: targetId!,
      created: !sectionId,
      subscription: saved,
      message: sectionId ? `订阅「${name}」配置已更新` : `已新增订阅「${name}」，可点击立即更新拉取节点`,
    };
  });
}

/** 删除 Nikki UCI 订阅（禁止删除当前生效订阅）。 */
export async function deleteNikkiSubscription(sectionIdInput: string): Promise<{ sectionId: string; message: string }> {
  await ensureOpenWrtSource();
  const sectionId = validateSafeIdentifier(sectionIdInput, '订阅标识', 64);
  if (!/^[a-zA-Z0-9_-]+$/.test(sectionId)) {
    throw new Error('订阅标识格式无效');
  }

  return enqueueClashWrite(async () => {
    const before = await readNikkiUciSnapshot();
    const target = before.subscriptions.find((sub) => sub.id === sectionId);
    if (!target) throw new Error(`订阅「${sectionId}」不存在`);
    if (target.isActive) {
      throw new Error(`订阅「${target.name}」当前正在生效，请先切换其他订阅或配置后再删除`);
    }

    await executeOpenWrtUbus(async (call) => {
      await assertNoPendingNikkiUciChanges(call);
      await call({
        object: 'uci',
        method: 'delete',
        args: { config: 'nikki', section: sectionId },
      });
      await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
    });

    invalidateClashCaches(false);
    return { sectionId, message: `已删除订阅「${target.name}」` };
  });
}

/** 切换 Nikki 生效订阅或本地配置文件：重载后验证 Mihomo 就绪，失败自动回滚到原配置。 */
export async function switchNikkiProfile(profileInput: string): Promise<ClashSwitchProfileResult> {
  await ensureOpenWrtSource();
  const profile = validateSafeIdentifier(profileInput, '目标配置', 160);

  if (profile.startsWith('subscription:')) {
    const id = profile.slice('subscription:'.length);
    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('目标订阅标识格式无效');
  } else if (profile.startsWith('file:')) {
    const fileName = profile.slice('file:'.length);
    if (!fileName || fileName.includes('/') || fileName.includes('\\') || fileName.includes('..') || !/\.(ya?ml)$/i.test(fileName)) {
      throw new Error('目标配置文件名格式无效');
    }
  } else {
    throw new Error('目标配置必须为 subscription:<id> 或 file:<name>');
  }

  return enqueueClashWrite(async () => {
    const before = await readNikkiUciSnapshot();
    const previousProfile = before.nikki.activeProfile;

    if (profile.startsWith('subscription:')) {
      const id = profile.slice('subscription:'.length);
      if (!before.subscriptions.some((sub) => sub.id === id)) {
        throw new Error(`目标订阅「${id}」不存在`);
      }
    } else if (before.profileFiles.length > 0 && !before.profileFiles.some((file) => file.id === profile)) {
      throw new Error(`目标配置文件「${profile.slice('file:'.length)}」不存在`);
    }

    if (previousProfile === profile) {
      return {
        previousProfile,
        profile,
        changed: false,
        controllerReady: true,
        rolledBack: false,
        message: '目标配置已处于生效状态，无需重复切换',
      };
    }

    await executeOpenWrtUbus(async (call) => {
      await assertNoPendingNikkiUciChanges(call);
      await call({
        object: 'uci',
        method: 'set',
        args: { config: 'nikki', section: 'config', values: { profile } },
      });
      await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
    });

    let switchError: string | null = null;
    try {
      await executeOpenWrtUbus((call) => call({
        object: 'rc',
        method: 'init',
        args: { name: 'nikki', action: 'reload' },
        timeoutMs: 35_000,
      }));
      invalidateClashCaches(true);
      const health = await waitForMihomoReady(18_000);
      if (health.ready) {
        return {
          previousProfile,
          profile,
          changed: true,
          controllerReady: true,
          rolledBack: false,
          message: `已切换生效配置为 ${profile}，Mihomo 核心校验就绪`,
        };
      }
      switchError = '切换后 Mihomo 核心在 18 秒内未能恢复正常响应';
    } catch (error) {
      switchError = error instanceof Error ? error.message : 'Nikki 重载失败';
    }

    // 失败保护：自动回滚至原配置并重载
    if (previousProfile) {
      try {
        await executeOpenWrtUbus(async (call) => {
          await call({
            object: 'uci',
            method: 'set',
            args: { config: 'nikki', section: 'config', values: { profile: previousProfile } },
          });
          await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
          await call({
            object: 'rc',
            method: 'init',
            args: { name: 'nikki', action: 'reload' },
            timeoutMs: 30_000,
          });
        });
        invalidateClashCaches(true);
        const restored = await waitForMihomoReady(15_000);
        throw new Error(
          restored.ready
            ? `${switchError}；已自动回滚至原配置（${previousProfile}）并恢复运行`
            : `${switchError}；已回写原配置（${previousProfile}），但控制器仍在恢复中，请稍后核对`,
        );
      } catch (rollbackError) {
        if (rollbackError instanceof Error && rollbackError.message.includes('已自动回滚')) {
          throw rollbackError;
        }
        if (rollbackError instanceof Error && rollbackError.message.includes('已回写原配置')) {
          throw rollbackError;
        }
        throw new Error(`${switchError}；自动回滚也失败，请立即在路由器检查 Nikki 配置`);
      }
    }

    throw new Error(switchError);
  });
}

async function resolveValidRuleTargets(): Promise<Set<string>> {
  const targets = new Set<string>(BUILTIN_RULE_TARGETS);
  try {
    const { data } = await mihomoFetch<Record<string, unknown>>('/proxies', { timeoutMs: 4000 });
    for (const [name, raw] of Object.entries(asRecord(asRecord(data).proxies))) {
      if (Array.isArray(asRecord(raw).all)) targets.add(name);
    }
  } catch {
    // 控制器离线时保留内置目标
  }
  return targets;
}

/** 新增 Nikki UCI 自定义分流规则（写入前校验目标策略与语法，重载失败自动回滚）。 */
export async function addNikkiCustomRule(input: {
  type: NikkiRuleType;
  matcher: string;
  node: string;
  noResolve?: boolean;
  enabled?: boolean;
  reloadAfter?: boolean;
}): Promise<{ id: string; reloaded: boolean; message: string }> {
  await ensureOpenWrtSource();
  if (!NIKKI_RULE_TYPES.includes(input.type)) {
    throw new Error(`不支持的规则类型：${input.type}`);
  }
  const matcher = validateRuleMatcher(input.type, input.matcher);
  const node = validateSafeIdentifier(input.node, '目标策略', 128);
  if (/[,\r\n]/.test(node)) throw new Error('目标策略不能包含逗号或换行符');
  const validTargets = await resolveValidRuleTargets();
  if (validTargets.size > BUILTIN_RULE_TARGETS.size && !validTargets.has(node)) {
    throw new Error(`目标策略「${node}」不在当前 Mihomo 策略组或内置动作中`);
  }
  const enabled = input.enabled ?? true;
  const noResolve = Boolean(input.noResolve) && ['IP-CIDR', 'IP-CIDR6', 'SRC-IP-CIDR', 'GEOIP'].includes(input.type);

  return enqueueClashWrite(async () => {
    let createdId = '';
    await executeOpenWrtUbus(async (call) => {
      await assertNoPendingNikkiUciChanges(call);
      const values: Record<string, string> = {
        enabled: enabled ? '1' : '0',
        type: input.type,
        node,
      };
      if (matcher) values.matcher = matcher;
      if (noResolve) values.no_resolve = '1';
      const added = await call({
        object: 'uci',
        method: 'add',
        args: { config: 'nikki', type: 'rule', values },
      });
      createdId = asText(added.section);
      if (!createdId) throw new Error('写入 Nikki 自定义规则失败');
      await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
    });

    if (input.reloadAfter) {
      try {
        await executeOpenWrtUbus((call) => call({
          object: 'rc',
          method: 'init',
          args: { name: 'nikki', action: 'reload' },
          timeoutMs: 30_000,
        }));
        invalidateClashCaches(true);
        const health = await waitForMihomoReady(16_000);
        if (!health.ready) throw new Error('重载后 Mihomo 控制器未恢复就绪');
        return { id: createdId, reloaded: true, message: '自定义分流规则已添加并重载生效' };
      } catch (error) {
        // 回滚刚创建的规则，防止破坏核心配置
        await executeOpenWrtUbus(async (call) => {
          await call({ object: 'uci', method: 'delete', args: { config: 'nikki', section: createdId }, allowErrorCodes: [4] });
          await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
          await call({ object: 'rc', method: 'init', args: { name: 'nikki', action: 'reload' }, timeoutMs: 30_000 });
        }).catch(() => undefined);
        invalidateClashCaches(true);
        throw new Error(
          `新增规则后重载校验失败（${error instanceof Error ? error.message : '未知错误'}），已自动回滚该规则`,
        );
      }
    }

    invalidateClashCaches(false);
    return { id: createdId, reloaded: false, message: '自定义分流规则已写入 UCI（重载 Nikki 后生效）' };
  });
}

/** 切换 Nikki UCI 自定义规则启用状态（保护 homeops 链路追踪托管规则）。 */
export async function toggleNikkiCustomRule(input: {
  id: string;
  enabled: boolean;
  reloadAfter?: boolean;
}): Promise<{ id: string; enabled: boolean; reloaded: boolean; message: string }> {
  await ensureOpenWrtSource();
  const id = validateSafeIdentifier(input.id, '规则标识', 64);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('规则标识格式无效');

  return enqueueClashWrite(async () => {
    const before = await readNikkiUciSnapshot();
    const target = before.uciRules.find((rule) => rule.id === id);
    if (!target) throw new Error(`自定义规则「${id}」不存在`);
    if (target.managedByHomeOps) {
      throw new Error('该规则由「链路分析」托管，请前往链路分析页面修改或移除，避免配置漂移');
    }

    const previousEnabled = target.enabled;
    await executeOpenWrtUbus(async (call) => {
      await assertNoPendingNikkiUciChanges(call);
      await call({
        object: 'uci',
        method: 'set',
        args: { config: 'nikki', section: id, values: { enabled: input.enabled ? '1' : '0' } },
      });
      await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
    });

    if (input.reloadAfter) {
      try {
        await executeOpenWrtUbus((call) => call({
          object: 'rc',
          method: 'init',
          args: { name: 'nikki', action: 'reload' },
          timeoutMs: 30_000,
        }));
        invalidateClashCaches(true);
        const health = await waitForMihomoReady(16_000);
        if (!health.ready) throw new Error('重载后 Mihomo 控制器未恢复就绪');
        return {
          id,
          enabled: input.enabled,
          reloaded: true,
          message: input.enabled ? '已启用该规则并重载生效' : '已停用该规则并重载生效',
        };
      } catch (error) {
        await executeOpenWrtUbus(async (call) => {
          await call({
            object: 'uci',
            method: 'set',
            args: { config: 'nikki', section: id, values: { enabled: previousEnabled ? '1' : '0' } },
          });
          await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
          await call({ object: 'rc', method: 'init', args: { name: 'nikki', action: 'reload' }, timeoutMs: 30_000 });
        }).catch(() => undefined);
        invalidateClashCaches(true);
        throw new Error(
          `更新规则后重载校验失败（${error instanceof Error ? error.message : '未知错误'}），已自动回滚原状态`,
        );
      }
    }

    invalidateClashCaches(false);
    return {
      id,
      enabled: input.enabled,
      reloaded: false,
      message: input.enabled ? '已启用该规则（重载 Nikki 后生效）' : '已停用该规则（重载 Nikki 后生效）',
    };
  });
}

/** 删除 Nikki UCI 自定义规则（保护 homeops 链路追踪托管规则，支持重载回滚）。 */
export async function deleteNikkiCustomRule(input: {
  id: string;
  reloadAfter?: boolean;
}): Promise<{ id: string; reloaded: boolean; message: string }> {
  await ensureOpenWrtSource();
  const id = validateSafeIdentifier(input.id, '规则标识', 64);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('规则标识格式无效');

  return enqueueClashWrite(async () => {
    const before = await readNikkiUciSnapshot();
    const target = before.uciRules.find((rule) => rule.id === id);
    if (!target) throw new Error(`自定义规则「${id}」不存在`);
    if (target.managedByHomeOps) {
      throw new Error('该规则由「链路分析」托管，请前往链路分析页面移除');
    }

    await executeOpenWrtUbus(async (call) => {
      await assertNoPendingNikkiUciChanges(call);
      await call({ object: 'uci', method: 'delete', args: { config: 'nikki', section: id } });
      await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
    });

    if (input.reloadAfter) {
      try {
        await executeOpenWrtUbus((call) => call({
          object: 'rc',
          method: 'init',
          args: { name: 'nikki', action: 'reload' },
          timeoutMs: 30_000,
        }));
        invalidateClashCaches(true);
        const health = await waitForMihomoReady(16_000);
        if (!health.ready) throw new Error('重载后 Mihomo 控制器未恢复就绪');
        return { id, reloaded: true, message: '已删除自定义规则并重载生效' };
      } catch (error) {
        await executeOpenWrtUbus(async (call) => {
          const restoreValues: Record<string, string> = {
            enabled: target.enabled ? '1' : '0',
            type: target.type,
            node: target.node,
          };
          if (target.matcher) restoreValues.matcher = target.matcher;
          if (target.noResolve) restoreValues.no_resolve = '1';
          await call({
            object: 'uci',
            method: 'add',
            args: { config: 'nikki', type: 'rule', name: id, values: restoreValues },
          });
          await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
          await call({ object: 'rc', method: 'init', args: { name: 'nikki', action: 'reload' }, timeoutMs: 30_000 });
        }).catch(() => undefined);
        invalidateClashCaches(true);
        throw new Error(
          `删除规则后重载失败（${error instanceof Error ? error.message : '未知错误'}），已尝试恢复原规则`,
        );
      }
    }

    invalidateClashCaches(false);
    return { id, reloaded: false, message: '已删除自定义规则（重载 Nikki 后生效）' };
  });
}

// 统一导出的校验 Schema（供 HTTP API 路由与测试复用）
const clashModeSchema = z.enum(['rule', 'global', 'direct']);
const clashLogLevelSchema = z.enum(['silent', 'error', 'warning', 'info', 'debug']);
const nikkiRuleTypeSchema = z.enum([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-WILDCARD',
  'DOMAIN-REGEX',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'DST-PORT',
  'GEOSITE',
  'GEOIP',
  'RULE-SET',
  'PROCESS-NAME',
  'MATCH',
]);

export const clashActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('select-proxy'),
    group: z.string().trim().min(1).max(160),
    proxy: z.string().trim().min(1).max(160),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('unpin-group'),
    group: z.string().trim().min(1).max(160),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('set-mode'),
    mode: clashModeSchema,
    persistToUci: z.boolean().default(true),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('set-log-level'),
    logLevel: clashLogLevelSchema,
    persistToUci: z.boolean().default(true),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('test-proxy-delay'),
    name: z.string().trim().min(1).max(160),
    url: z.string().trim().max(2048).optional(),
    timeoutMs: z.number().int().min(1000).max(15_000).optional(),
  }),
  z.strictObject({
    action: z.literal('test-group-delay'),
    group: z.string().trim().min(1).max(160),
    url: z.string().trim().max(2048).optional(),
    timeoutMs: z.number().int().min(1000).max(15_000).optional(),
  }),
  z.strictObject({
    action: z.literal('update-proxy-provider'),
    name: z.string().trim().min(1).max(160),
    healthcheck: z.boolean().default(false),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('healthcheck-proxy-provider'),
    name: z.string().trim().min(1).max(160),
  }),
  z.strictObject({
    action: z.literal('update-rule-provider'),
    name: z.string().trim().min(1).max(160),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('update-subscription'),
    sectionId: z.string().trim().min(1).max(64),
    reloadAfter: z.boolean().default(false),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('save-subscription'),
    sectionId: z.string().trim().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(64),
    url: z.string().trim().max(2048).optional(),
    infoUrl: z.string().trim().max(2048).optional(),
    userAgent: z.string().trim().min(1).max(64).default('clash'),
    prefer: z.enum(['remote', 'local']).default('remote'),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('delete-subscription'),
    sectionId: z.string().trim().min(1).max(64),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('switch-profile'),
    profile: z.string().trim().min(1).max(160),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('validate-config'),
  }),
  z.strictObject({
    action: z.literal('reload-config'),
    strategy: z.enum(['hot', 'nikki-reload', 'nikki-restart']),
    validateFirst: z.boolean().default(true),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('add-uci-rule'),
    type: nikkiRuleTypeSchema,
    matcher: z.string().trim().max(256).default(''),
    node: z.string().trim().min(1).max(128),
    noResolve: z.boolean().default(false),
    enabled: z.boolean().default(true),
    reloadAfter: z.boolean().default(true),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('toggle-uci-rule'),
    id: z.string().trim().min(1).max(64),
    enabled: z.boolean(),
    reloadAfter: z.boolean().default(true),
    confirm: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('delete-uci-rule'),
    id: z.string().trim().min(1).max(64),
    reloadAfter: z.boolean().default(true),
    confirm: z.literal(true),
  }),
]);

export type ClashActionInput = z.infer<typeof clashActionSchema>;
