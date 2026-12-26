import { randomUUID } from 'node:crypto';

import { isInternalHref } from '@/app/utils/home-service-href';
import { getRepositories } from '@/app/server/repositories';
import type { JsonValue } from '@/app/server/repositories/types';
import { HOME_WIDGET_IDS, HOME_WIDGET_OPTIONS } from '@/app/server/home-widgets/registry';
import type {
  HomeServiceAccent,
  HomeServiceCard,
  HomeServiceGroupOption,
  HomeServiceStatus,
  HomeServiceTier,
  HomeWidgetId,
} from '@/app/types/home-service.type';

type UnknownRecord = Record<string, unknown>;

const CONFIG_KEY = 'home-services';
/** 4：已保存清单更旧时，读取时补上当时还没有的内置卡片。用户保存后不再把删掉的卡片补回去。 */
const CONFIG_VERSION = 4;
const MAX_CARDS = 100;
const MAX_GROUPS = 24;
const GROUP_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/;
const ACCENTS = new Set<HomeServiceAccent>(['cyan', 'green', 'amber', 'pink', 'violet']);
const TIERS = new Set<HomeServiceTier>(['primary', 'secondary']);

/** 旧版固定分组；既作为新配置的初始分组，也作为旧配置（没有 groups 字段）的回退。 */
export const DEFAULT_HOME_SERVICE_GROUPS: HomeServiceGroupOption[] = [
  { id: 'core', label: '核心服务', short: 'CORE SERVICES' },
  { id: 'public', label: '公网服务', short: 'PUBLIC ACCESS' },
  { id: 'intranet', label: '局域网服务', short: 'LOCAL NETWORK' },
  { id: 'intranetWidget', label: '基础设施', short: 'INFRASTRUCTURE WIDGETS' },
];

export { HOME_WIDGET_OPTIONS };

/**
 * 仅包含站内功能。部署相关的服务、地址和设备信息从当前实例数据库读取。
 */
export const DEFAULT_HOME_SERVICES: HomeServiceCard[] = [
  { id: 'myspeed', name: '网络测速', description: '内置宽带与内网测速', href: '/admin/netdash/v2/speed', group: 'core', accent: 'amber', enabled: true, tier: 'primary', host: '内置', deploy: 'HomeOps 内置', iconUrl: '', iconTreatment: 'normal', widgetId: 'myspeed' },
];

/** 服务已停。读和保存都丢掉这两张卡，避免旧清单或未刷新的页面把它们写回去。 */
const RETIRED_HOME_SERVICE_IDS = new Set(['go2rtc', 'homepage-legacy']);

interface HomeServiceConfig {
  groups: HomeServiceGroupOption[];
  cards: HomeServiceCard[];
}

const globalState = globalThis as typeof globalThis & {
  // 换一个 key，避免开发环境 HMR 拿到旧结构的缓存对象。
  homeServiceConfigCacheV8?: {
    config: HomeServiceConfig;
    loadedAt: number;
    loading: Promise<HomeServiceConfig> | null;
  };
};

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneCards(cards: HomeServiceCard[]): HomeServiceCard[] {
  return cards.map((card) => ({ ...card }));
}

function cloneGroups(groups: HomeServiceGroupOption[]): HomeServiceGroupOption[] {
  return groups.map((group) => ({ ...group }));
}

function cloneConfig(config: HomeServiceConfig): HomeServiceConfig {
  return { groups: cloneGroups(config.groups), cards: cloneCards(config.cards) };
}

function defaultConfig(): HomeServiceConfig {
  return {
    groups: cloneGroups(DEFAULT_HOME_SERVICE_GROUPS),
    cards: cloneCards(DEFAULT_HOME_SERVICES),
  };
}

function getCache() {
  globalState.homeServiceConfigCacheV8 ??= {
    config: defaultConfig(),
    loadedAt: 0,
    loading: null,
  };
  return globalState.homeServiceConfigCacheV8;
}

function requiredText(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`);
  return value.trim().slice(0, maxLength);
}

function optionalText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/** 空字符串保持为空。写了路径但没带前导斜杠时补上，避免保存时被清掉。 */
function normalizeProbePath(value: unknown): string {
  const probePath = optionalText(value, 120);
  if (!probePath) return '';
  return probePath.startsWith('/') ? probePath : `/${probePath}`;
}

function canonicalServiceHref(href: string): string {
  try {
    const url = new URL(href.trim());
    url.hash = '';
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${path}${url.search}`;
  } catch {
    return href.trim().replace(/\/+$/, '');
  }
}

function isLanHost(hostname: string): boolean {
  return hostname === 'localhost'
    || hostname.endsWith('.local')
    || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|127\.)/.test(hostname);
}

/** 站内链接优先放 core，外部链接按域名区分公网和内网。 */
export function inferHomeServiceGroup(href: string, groups: HomeServiceGroupOption[]): string {
  let hostname = '';
  try {
    hostname = new URL(href).hostname;
  } catch {
    hostname = '';
  }
  const preferred = isInternalHref(href) ? 'core' : isLanHost(hostname) ? 'intranet' : 'public';
  if (groups.some((group) => group.id === preferred)) return preferred;
  return groups[0]?.id ?? '';
}

/** 用名称生成卡片 id。纯中文等无法生成时返回空字符串，由调用方改用随机 id。 */
export function homeServiceIdFromName(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);
  return /^[a-z0-9]/.test(slug) ? slug : '';
}

export interface HomeServiceCreateInput {
  name: string;
  href: string;
  description?: string;
  id?: string;
  group?: string;
  accent?: HomeServiceAccent;
  enabled?: boolean;
  tier?: HomeServiceTier;
  host?: string;
  deploy?: string;
  probePath?: string;
  iconUrl?: string;
  iconTreatment?: 'normal' | 'invert';
  widgetId?: HomeWidgetId | null;
}

/** 把「新增一张卡」的最小参数补成完整卡片。id 或地址已存在时拒绝，避免静默写成另一张卡。 */
export function prepareHomeServiceCreate(
  input: HomeServiceCreateInput,
  existing: HomeServiceCard[],
  groups: HomeServiceGroupOption[],
): HomeServiceCard {
  const requestedId = input.id?.trim() || homeServiceIdFromName(input.name);
  if (requestedId && existing.some((card) => card.id === requestedId)) {
    throw new Error(`服务卡片 ${requestedId} 已存在，请改用修改`);
  }
  const hrefKey = canonicalServiceHref(input.href);
  const sameHref = existing.find((card) => canonicalServiceHref(card.href) === hrefKey);
  if (sameHref) throw new Error(`这个地址已有卡片 ${sameHref.id}（${sameHref.name}），请改用修改`);
  const requestedGroup = input.group?.trim() ?? '';
  if (requestedGroup && !groups.some((group) => group.id === requestedGroup)) {
    throw new Error(`分组 ${requestedGroup} 不存在`);
  }
  let hostname = '';
  try {
    hostname = new URL(input.href).hostname;
  } catch {
    hostname = '';
  }
  return {
    id: requestedId,
    name: input.name,
    description: input.description ?? '',
    href: input.href,
    group: requestedGroup || inferHomeServiceGroup(input.href, groups),
    accent: input.accent ?? 'cyan',
    enabled: input.enabled !== false,
    tier: input.tier ?? 'secondary',
    host: input.host ?? hostname,
    deploy: input.deploy ?? '',
    probePath: input.probePath ?? '',
    iconUrl: input.iconUrl ?? '',
    iconTreatment: input.iconTreatment === 'invert' ? 'invert' : 'normal',
    widgetId: input.widgetId ?? null,
  };
}

function serviceHref(value: unknown, label: string): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error(`${label}不能为空`);
  if (isInternalHref(raw)) return raw;
  return httpUrl(raw, label, true);
}

function httpUrl(value: unknown, label: string, required: boolean): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw && !required) return '';
  if (!raw) throw new Error(`${label}不能为空`);
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    return url.toString();
  } catch {
    throw new Error(`${label}必须是有效的 HTTP 或 HTTPS 地址`);
  }
}

function normalizeGroup(value: unknown, index: number, ids: Set<string>): HomeServiceGroupOption {
  if (!isRecord(value)) throw new Error(`第 ${index + 1} 个分组格式无效`);
  const requestedId = typeof value.id === 'string' ? value.id.trim() : '';
  const id = GROUP_ID_PATTERN.test(requestedId) ? requestedId : `group-${randomUUID()}`;
  if (ids.has(id)) throw new Error(`第 ${index + 1} 个分组 id 重复`);
  ids.add(id);
  return {
    id,
    label: requiredText(value.label, '分组名称', 20),
    short: optionalText(value.short, 40),
  };
}

/** 校验并归一化分组清单（保存用；至少保留一个分组）。 */
export function normalizeHomeServiceGroups(value: unknown): HomeServiceGroupOption[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('至少需要保留一个分组');
  if (value.length > MAX_GROUPS) throw new Error(`分组不能超过 ${MAX_GROUPS} 个`);
  const ids = new Set<string>();
  return value.map((group, index) => normalizeGroup(group, index, ids));
}

/** 读取时解析分组：缺失或损坏都退回默认分组，避免整份配置不可用。 */
function resolveGroups(value: unknown): HomeServiceGroupOption[] {
  if (!Array.isArray(value) || value.length === 0) return cloneGroups(DEFAULT_HOME_SERVICE_GROUPS);
  try {
    return normalizeHomeServiceGroups(value);
  } catch (error) {
    console.warn('首页分组配置无效，使用默认分组:', error);
    return cloneGroups(DEFAULT_HOME_SERVICE_GROUPS);
  }
}

function normalizeCard(
  value: unknown,
  index: number,
  ids: Set<string>,
  groups: HomeServiceGroupOption[],
  fallbackGroup: boolean,
): HomeServiceCard {
  if (!isRecord(value)) throw new Error(`第 ${index + 1} 张卡片格式无效`);
  const requestedId = typeof value.id === 'string' ? value.id.trim() : '';
  let id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(requestedId) ? requestedId : `custom-${randomUUID()}`;
  while (ids.has(id)) id = `custom-${randomUUID()}`;
  ids.add(id);

  const requestedGroup = typeof value.group === 'string' ? value.group.trim() : '';
  const fallback = groups[0]?.id ?? '';
  const group = groups.some((item) => item.id === requestedGroup)
    ? requestedGroup
    : (fallbackGroup ? fallback : '');
  const accent = value.accent as HomeServiceAccent;
  // 旧配置可能没有 widgetId 字段，应按「无 Widget」处理，而不是判为非法值。
  const widgetId = value.widgetId === null || value.widgetId === undefined || value.widgetId === ''
    ? null
    : value.widgetId as HomeWidgetId;
  if (!group) throw new Error(`第 ${index + 1} 张卡片分组无效（${requestedGroup || '未填写'}）`);
  if (!ACCENTS.has(accent)) throw new Error(`第 ${index + 1} 张卡片颜色无效`);
  if (widgetId !== null && !HOME_WIDGET_IDS.has(widgetId)) throw new Error(`第 ${index + 1} 张卡片 Widget 无效`);

  // 旧配置没有 tier 字段：按二级页面处理，避免历史卡片一股脑涌回首页。
  const requestedTier = value.tier as HomeServiceTier | undefined;
  const tier: HomeServiceTier = requestedTier && TIERS.has(requestedTier) ? requestedTier : 'secondary';
  const probePath = normalizeProbePath(value.probePath);

  return {
    id,
    name: requiredText(value.name, '卡片名称', 60),
    description: optionalText(value.description, 120),
    href: serviceHref(value.href, '服务地址'),
    group,
    accent,
    enabled: value.enabled !== false,
    tier,
    host: optionalText(value.host, 40).replace(/\s+/g, ' '),
    deploy: optionalText(value.deploy, 40),
    probePath,
    iconUrl: httpUrl(value.iconUrl, '图标地址', false),
    iconTreatment: value.iconTreatment === 'invert' ? 'invert' : 'normal',
    widgetId,
  };
}

/**
 * 旧配置里 Widget 为空时补上的类型。探活路径只在字段缺失时写入，显式清空（''）保持为空。
 * 不在内置清单里的卡片（例如 ai-dashboard）也靠这张表挂上数据。
 */
const DEFAULT_CARD_WIDGETS: Record<string, { widgetId: HomeWidgetId; probePath?: string }> = {
  newapi: { widgetId: 'newapi' },
  openlist: { widgetId: 'openlist' },
  'open-notebook': { widgetId: 'notebook' },
  surge: { widgetId: 'surge' },
  adguard: { widgetId: 'adguard' },
  openclaw: { widgetId: 'openclaw' },
  myspeed: { widgetId: 'myspeed' },
  sub2api: { widgetId: 'probe', probePath: '/health' },
  'sub2api-public': { widgetId: 'probe', probePath: '/health' },
  dokploy: { widgetId: 'probe', probePath: '/api/health' },
  'dokploy-public': { widgetId: 'probe', probePath: '/api/health' },
  'mediary-scout': { widgetId: 'probe', probePath: '/api/health' },
  'neko-master': { widgetId: 'probe', probePath: '/' },
  memos: { widgetId: 'probe', probePath: '/healthz' },
  prowlarr: { widgetId: 'probe', probePath: '/ping' },
  'ai-dashboard': { widgetId: 'probe', probePath: '/api/health' },
};

function widgetFieldMissing(value: UnknownRecord): boolean {
  return !Object.prototype.hasOwnProperty.call(value, 'widgetId') || value.widgetId === undefined;
}

function widgetCleared(value: UnknownRecord): boolean {
  return Object.prototype.hasOwnProperty.call(value, 'widgetId')
    && (value.widgetId === null || value.widgetId === '');
}

/** 没写 Widget 时补默认。显式选「无」只在旧版本读取时补，保存后保持为空。 */
function withDefaultWidget(value: UnknownRecord, fillClearedWidget: boolean): UnknownRecord {
  const id = typeof value.id === 'string' ? value.id : '';
  const defaults = DEFAULT_CARD_WIDGETS[id];
  if (!defaults) return value;
  const unset = widgetFieldMissing(value) || (fillClearedWidget && widgetCleared(value));
  const next: UnknownRecord = unset ? { ...value, widgetId: defaults.widgetId } : value;
  const selected = unset ? defaults.widgetId : value.widgetId;
  const probeMissing = !Object.prototype.hasOwnProperty.call(value, 'probePath') || value.probePath == null;
  if (selected === defaults.widgetId && probeMissing && defaults.probePath) {
    return { ...next, probePath: defaults.probePath };
  }
  return next;
}

/** 按 id 把内置卡片的默认 tier / host / deploy 回填到旧配置，只补缺省字段，不覆盖用户已有取值。 */
const BUILT_IN_BY_ID = new Map(DEFAULT_HOME_SERVICES.map((card) => [card.id, card]));

/** 配置里是否显式出现过该字段（空字符串算显式清空，null/undefined 视为未提供）。 */
function hasExplicitValue(raw: UnknownRecord, key: keyof HomeServiceCard): boolean {
  return Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== null && raw[key] !== undefined;
}

function backfillDefaults(card: HomeServiceCard, raw: UnknownRecord): HomeServiceCard {
  const builtIn = BUILT_IN_BY_ID.get(card.id);
  if (!builtIn) return card;
  return {
    ...card,
    tier: card.tier ?? builtIn.tier,
    // 只有旧配置里缺失的字段才回填；显式清空（host: ''）必须保留，否则用户改了会被"改回去"。
    host: hasExplicitValue(raw, 'host') ? card.host : builtIn.host,
    deploy: hasExplicitValue(raw, 'deploy') ? card.deploy : builtIn.deploy,
    probePath: hasExplicitValue(raw, 'probePath') ? card.probePath : builtIn.probePath,
  };
}

function migrateLegacyCard(value: unknown, fillClearedWidget: boolean): unknown {
  if (!isRecord(value)) return value;
  // 旧默认把 MySpeed 放在局域网。只把这一处迁到核心服务，用户改过的分组保持不变。
  const placed = value.id === 'myspeed' && (value.group === 'intranet' || value.group === undefined || value.group === '')
    ? { ...value, group: 'core', tier: value.tier ?? 'primary' }
    : value;
  return withDefaultWidget(placed, fillClearedWidget);
}

/** 旧清单缺了后来才加的内置卡片时补上。版本已是当前版本则不再补，避免把用户删掉的卡片加回来。 */
export function mergeUnseenBuiltInWidgets(cards: HomeServiceCard[], storedVersion: number): HomeServiceCard[] {
  if (storedVersion >= CONFIG_VERSION) return cards;
  const ids = new Set(cards.map((card) => card.id));
  const missing = DEFAULT_HOME_SERVICES.filter((card) => !ids.has(card.id));
  if (missing.length === 0) return cards;
  return [...cards, ...missing.map((card) => ({ ...card }))];
}

/** 校验并归一化整份卡片清单（纯函数，供读取、保存与测试复用）。 */
export function normalizeHomeServiceCards(
  value: unknown,
  groups: HomeServiceGroupOption[] = DEFAULT_HOME_SERVICE_GROUPS,
  options: { fallbackGroup?: boolean; fillClearedWidget?: boolean } = {},
): HomeServiceCard[] {
  const rawCards = isRecord(value) && Array.isArray(value.cards) ? value.cards : null;
  if (!rawCards) return cloneCards(DEFAULT_HOME_SERVICES);
  if (rawCards.length > MAX_CARDS) throw new Error(`首页卡片不能超过 ${MAX_CARDS} 张`);
  if (groups.length === 0) throw new Error('至少需要一个分组');
  const ids = new Set<string>();
  return rawCards.flatMap((card, index) => {
    if (isRecord(card) && typeof card.id === 'string' && RETIRED_HOME_SERVICE_IDS.has(card.id)) return [];
    const migrated = migrateLegacyCard(card, options.fillClearedWidget !== false);
    return [backfillDefaults(
      normalizeCard(migrated, index, ids, groups, options.fallbackGroup === true),
      isRecord(migrated) ? migrated : {},
    )];
  });
}

/** 读取并缓存 { groups, cards } 配置；未保存过时返回内置清单。 */
async function loadHomeConfig(): Promise<HomeServiceConfig> {
  const cache = getCache();
  // CLI 和 Web 实例共享配置，定期回读以同步其他进程的更改。
  if (Date.now() - cache.loadedAt < 15_000) return cache.config;
  if (cache.loading) return cache.loading;
  cache.loading = (async () => {
    try {
      const value = await getRepositories().appConfig.getJson(CONFIG_KEY);
      const groups = resolveGroups(isRecord(value) ? value.groups : undefined);
      const storedVersion = isRecord(value) && typeof value.version === 'number' ? value.version : 0;
      let cards = normalizeHomeServiceCards(value, groups, {
        fallbackGroup: true,
        fillClearedWidget: storedVersion < CONFIG_VERSION,
      });
      if (isRecord(value) && Array.isArray(value.cards) && storedVersion < CONFIG_VERSION) {
        cards = mergeUnseenBuiltInWidgets(cards, storedVersion);
      }
      cache.config = { groups, cards };
    } catch (error) {
      console.error('读取首页卡片配置失败，使用内置清单:', error);
      if (!cache.loadedAt) cache.config = defaultConfig();
    } finally {
      cache.loadedAt = Date.now();
    }
    return cache.config;
  })().finally(() => {
    cache.loading = null;
  });
  return cache.loading;
}

/** 持久化同时更新进程内缓存；写入版本 2 结构与分组一起保存。 */
async function persistHomeConfig(config: HomeServiceConfig): Promise<void> {
  const stored: JsonValue = {
    version: CONFIG_VERSION,
    groups: config.groups.map((group) => ({ id: group.id, label: group.label, short: group.short })),
    cards: config.cards.map((card) => ({ ...card })),
  };
  await getRepositories().appConfig.upsertJson(CONFIG_KEY, stored);
  const cache = getCache();
  cache.config = cloneConfig(config);
  cache.loadedAt = Date.now();
}

/** 读取当前首页卡片配置；未保存过时返回内置清单。 */
export async function getHomeServices(): Promise<HomeServiceCard[]> {
  return cloneCards((await loadHomeConfig()).cards);
}

/** 读取当前首页分组（按首页展示顺序）。 */
export async function getHomeServiceGroups(): Promise<HomeServiceGroupOption[]> {
  return cloneGroups((await loadHomeConfig()).groups);
}

/** 校验并持久化完整卡片清单；分组沿用当前配置。 */
export async function saveHomeServices(value: unknown): Promise<HomeServiceCard[]> {
  if (!Array.isArray(value)) throw new Error('卡片清单格式无效');
  const config = await loadHomeConfig();
  const cards = normalizeHomeServiceCards({ cards: value }, config.groups, { fillClearedWidget: false });
  await persistHomeConfig({ groups: config.groups, cards });
  return cloneCards(cards);
}

/** 覆盖保存分组清单；分组里还有服务时禁止删除，避免卡片失去归属。 */
export async function saveHomeServiceGroups(value: unknown): Promise<HomeServiceGroupOption[]> {
  const config = await loadHomeConfig();
  const groups = normalizeHomeServiceGroups(value);
  const validIds = new Set(groups.map((group) => group.id));
  const removed = config.groups.filter((group) => !validIds.has(group.id));
  for (const group of removed) {
    const count = config.cards.filter((card) => card.group === group.id).length;
    if (count > 0) {
      throw new Error(`分组「${group.label}」下还有 ${count} 个服务，请先把它们移到其他分组`);
    }
  }
  await persistHomeConfig({ groups, cards: config.cards });
  return cloneGroups(groups);
}

export function getHomeServiceWidgetOptions(): typeof HOME_WIDGET_OPTIONS {
  return [...HOME_WIDGET_OPTIONS];
}

function findCard(cards: HomeServiceCard[], id: string): HomeServiceCard {
  const card = cards.find((item) => item.id === id);
  if (!card) throw new Error(`服务卡片 ${id} 不存在`);
  return card;
}

/** 局部修改一张卡片：只覆盖调用方给出的字段，其余保持原值。 */
export async function updateHomeService(id: string, patch: Partial<HomeServiceCard>): Promise<HomeServiceCard[]> {
  const cards = await getHomeServices();
  findCard(cards, id);
  const next = cards.map((card) => card.id === id ? { ...card, ...patch, id: card.id } : card);
  return saveHomeServices(next);
}

/** 同组内上移/下移一位，跨组不改。 */
export async function reorderHomeService(id: string, direction: 'up' | 'down'): Promise<HomeServiceCard[]> {
  const cards = await getHomeServices();
  const card = findCard(cards, id);
  const groupCards = cards.filter((item) => item.group === card.group);
  const position = groupCards.findIndex((item) => item.id === id);
  const targetPosition = direction === 'up' ? position - 1 : position + 1;
  if (position < 0 || targetPosition < 0 || targetPosition >= groupCards.length) return cards;
  const fromIndex = cards.findIndex((item) => item.id === id);
  const toIndex = cards.findIndex((item) => item.id === groupCards[targetPosition].id);
  const next = [...cards];
  [next[fromIndex], next[toIndex]] = [next[toIndex], next[fromIndex]];
  return saveHomeServices(next);
}

export function isBuiltInHomeService(id: string): boolean {
  return DEFAULT_HOME_SERVICES.some((card) => card.id === id);
}

const PROBE_TIMEOUT_MS = 3_000;
const PROBE_CONCURRENCY = 8;

/** 单个服务探活：跟随重定向，不下载响应体；401/403 视为服务在线（只是需要登录）。 */
async function probeOne(card: HomeServiceCard): Promise<HomeServiceStatus> {
  if (!/^https?:\/\//i.test(card.href)) {
    return { id: card.id, ok: false, latencyMs: null, checkedAt: Date.now() };
  }
  const startedAt = Date.now();
  const target = new URL(card.probePath || '/health', card.href).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const response = await fetch(target, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'homeops-home-status/1.0' },
    });
    return { id: card.id, ok: response.ok || response.status === 401 || response.status === 403, latencyMs: Date.now() - startedAt, checkedAt: Date.now() };
  } catch {
    return { id: card.id, ok: false, latencyMs: null, checkedAt: Date.now() };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 并发探测所有声明了 probePath 的卡片。
 * 「隐藏」只表示不上首页，不代表服务下线；服务器视角需要看到全部探活结果，
 * 这样「在线 x/y」里的 y 才等于真正被探测的卡片数。
 */
export async function probeHomeServices(): Promise<HomeServiceStatus[]> {
  const targets = (await getHomeServices()).filter((card) => card.probePath);
  const results: HomeServiceStatus[] = [];
  for (let index = 0; index < targets.length; index += PROBE_CONCURRENCY) {
    const batch = targets.slice(index, index + PROBE_CONCURRENCY);
    results.push(...await Promise.all(batch.map((card) => probeOne(card))));
  }
  return results;
}
