import { decryptSecret, encryptSecret } from '@/app/server/security/config-encryption.server';
import { createHash } from 'node:crypto';

import { getRepositories } from '@/app/server/repositories';
import { normalizeIpRule } from '@/app/server/ip-rules.server';
import {
  AI_USAGE_PALETTE_IDS,
  DEFAULT_AI_USAGE_PALETTE_ID,
  DEFAULT_VEHICLE_ENERGY_TYPE,
  VEHICLE_ENERGY_TYPES,
} from '@/app/types/ai-usage.type';
import type { JsonValue } from '@/app/server/repositories/types';
import type { AiUsagePaletteId, VehicleEnergyType } from '@/app/types/ai-usage.type';

/**
 * AI 用量监控（sub2api）配置存储。
 * 配置统一保存在 当前数据库的 AppConfig 表中。
 */

/** 共享池。只有加入同一个池的车可以互相借车。 */
export interface AiUsageSharePool {
  id: string;
  name: string;
}

export interface AiUsageAccountRef {
  id: number;
  /** 只归集这个 sub2api 分组下的 Key（精确匹配） */
  groupName: string;
  /** 车辆能源类型，仅影响用量卡片的视觉语义 */
  energyType: VehicleEnergyType;
  /** 所属共享池；未加入则不能借入或借出。 */
  poolId?: string;
}

export interface AiUsageConfig {
  /** 自动借车触发阈值；未配置默认 5%，0% 表示耗尽才换车。 */
  autoSwitchThresholdPercent?: number;
  /** sub2api 管理 API 地址（不含 /api/v1） */
  baseUrl: string;
  /** 管理 API Key（x-api-key，admin- 开头） */
  apiKey: string;
  /** 可互相借车的共享池。 */
  sharePools: AiUsageSharePool[];
  /** 需要监控的 GPT 账号 */
  accounts: AiUsageAccountRef[];
  /** 3D 用量图全局配色（所有车辆共用一套）；未配置默认电子绿。 */
  paletteId?: AiUsagePaletteId;
  /** IP 分组过滤：命中的 IP/网段不参与归组（IPv4 支持 CIDR，其他按精确匹配）。 */
  ignoredIps?: string[];
}

/** 旧「联盟」配置迁移进这个池，避免已有互借关系在升级后断开。 */
export const LEGACY_SHARE_POOL_ID = 'legacy-alliance';
export const LEGACY_SHARE_POOL_NAME = '默认共享池';
const POOL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;
const MAX_SHARE_POOLS = 20;
const MAX_SHARE_POOL_NAME = 24;

const CONFIG_KEY = 'ai-usage-config';
const PALETTE_IDS = new Set<string>(AI_USAGE_PALETTE_IDS);

/**
 * 数据源标识：baseUrl 归一化（标准 URL + 去掉尾部斜杠）后的 sha256。
 * 换车策略与历史快照共用同一标识；修改实现会让既有策略失去关联，必须保持稳定。
 */
export function computeAiUsageSourceId(baseUrl: string): string {
  const raw = (baseUrl ?? '').trim();
  let normalized = raw;
  try {
    normalized = new URL(raw).toString();
  } catch {
    // 非法地址仍给出稳定标识，不阻断读取层（管理接口会单独校验并报错）。
  }
  return createHash('sha256').update(normalized.replace(/\/+$/, '')).digest('hex');
}

export const DEFAULT_SUB2API_BASE_URL = '';

export const DEFAULT_AI_USAGE_CONFIG: AiUsageConfig = {
  baseUrl: DEFAULT_SUB2API_BASE_URL,
  apiKey: '',
  paletteId: DEFAULT_AI_USAGE_PALETTE_ID,
  sharePools: [],
  accounts: [],
};

const VEHICLE_ENERGY_TYPE_SET = new Set<string>(VEHICLE_ENERGY_TYPES);

/** IPv6 等非 IPv4 规则只按原样精确匹配，不做网段计算。 */
const IPV6_LIKE_PATTERN = /^[0-9a-fA-F:.]{2,45}$/;
const MAX_IGNORED_IPS = 200;

/** 归一化 IP 过滤规则：IPv4/CIDR 标准化，其余（IPv6）小写精确匹配，去重限长。 */
export function normalizeAiUsageIgnoredIps(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const normalized = normalizeIpRule(trimmed) ?? (IPV6_LIKE_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= MAX_IGNORED_IPS) break;
  }
  return result;
}

function readablePoolId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const id = value.trim();
  return POOL_ID_PATTERN.test(id) ? id : undefined;
}

function omitPool(account: AiUsageAccountRef): AiUsageAccountRef {
  if (!account.poolId) return account;
  const rest = { ...account };
  delete rest.poolId;
  return rest;
}

/** 旧配置没有共享池字段时，未显式关闭借车的车归入同一个默认池。 */
function legacySharingIds(value: unknown): Set<number> {
  const ids = new Set<number>();
  if (!Array.isArray(value)) return ids;
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const id = Number(entry.id);
    if (!Number.isInteger(id) || id <= 0 || entry.borrowingEnabled === false) continue;
    ids.add(id);
  }
  return ids;
}

/** 读取已保存的共享池：跳过空名称、重复项和非法标识。 */
export function normalizeAiUsageSharePools(value: unknown): AiUsageSharePool[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const names = new Set<string>();
  const pools: AiUsageSharePool[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const id = readablePoolId(entry.id);
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!id || !name || name.length > MAX_SHARE_POOL_NAME || ids.has(id) || names.has(name)) continue;
    ids.add(id);
    names.add(name);
    pools.push({ id, name });
    if (pools.length >= MAX_SHARE_POOLS) break;
  }
  return pools;
}

function assertSharePools(value: unknown): AiUsageSharePool[] {
  if (!Array.isArray(value)) throw new Error('共享池必须是列表');
  if (value.length > MAX_SHARE_POOLS) throw new Error(`共享池最多 ${MAX_SHARE_POOLS} 个`);
  const pools = normalizeAiUsageSharePools(value);
  if (pools.length !== value.length) throw new Error('共享池名称需要 1 到 24 个字，且标识和名称都不能重复');
  return pools;
}

export function normalizeAiUsageAccounts(value: unknown): AiUsageAccountRef[] {
  const raw = Array.isArray(value) ? value : [];
  const seen = new Set<number>();
  const result: AiUsageAccountRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const id = Number(entry.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    // 兼容旧配置：原 label 字段从本版本起解释为分组名；保存后只写 groupName。
    const groupName = typeof entry.groupName === 'string'
      ? entry.groupName.trim()
      : typeof entry.label === 'string' ? entry.label.trim() : '';
    if (!groupName) continue;
    const rawEnergyType = typeof entry.energyType === 'string' ? entry.energyType.trim() : '';
    const energyType = VEHICLE_ENERGY_TYPE_SET.has(rawEnergyType)
      ? rawEnergyType as VehicleEnergyType
      : DEFAULT_VEHICLE_ENERGY_TYPE;
    const poolId = readablePoolId(entry.poolId);
    result.push({
      id,
      groupName,
      energyType,
      ...(poolId ? { poolId } : {}),
    });
  }
  return result;
}

export function normalizeAiUsageConfig(value: unknown): AiUsageConfig {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const baseUrl = typeof raw.baseUrl === 'string' && raw.baseUrl.trim()
    ? raw.baseUrl.trim().replace(/\/+$/, '')
    : DEFAULT_AI_USAGE_CONFIG.baseUrl;
  const apiKey = typeof raw.apiKey === 'string' && raw.apiKey.trim()
    ? raw.apiKey.trim()
    : DEFAULT_AI_USAGE_CONFIG.apiKey;
  let accounts = normalizeAiUsageAccounts(raw.accounts);
  const explicitPools = Object.prototype.hasOwnProperty.call(raw, 'sharePools');
  let sharePools = explicitPools ? normalizeAiUsageSharePools(raw.sharePools) : [];
  if (!explicitPools && accounts.length > 0) {
    const sharing = legacySharingIds(raw.accounts);
    if (sharing.size > 0) {
      sharePools = [{ id: LEGACY_SHARE_POOL_ID, name: LEGACY_SHARE_POOL_NAME }];
      accounts = accounts.map((account) => sharing.has(account.id) ? { ...account, poolId: LEGACY_SHARE_POOL_ID } : omitPool(account));
    } else {
      accounts = accounts.map(omitPool);
    }
  } else {
    const ids = new Set(sharePools.map((pool) => pool.id));
    accounts = accounts.map((account) => account.poolId && ids.has(account.poolId) ? account : omitPool(account));
  }
  const paletteRaw = typeof raw.paletteId === 'string' ? raw.paletteId.trim() : '';
  const ignoredIps = normalizeAiUsageIgnoredIps(raw.ignoredIps);
  return {
    baseUrl,
    apiKey,
    sharePools,
    ...(PALETTE_IDS.has(paletteRaw) ? { paletteId: paletteRaw as AiUsagePaletteId } : {}),
    ...(ignoredIps.length > 0 ? { ignoredIps } : {}),
    ...(typeof raw.autoSwitchThresholdPercent === 'number' && Number.isFinite(raw.autoSwitchThresholdPercent) && raw.autoSwitchThresholdPercent >= 0 && raw.autoSwitchThresholdPercent <= 100 ? { autoSwitchThresholdPercent: raw.autoSwitchThresholdPercent } : {}),
    accounts,
  };
}

export async function getAiUsageConfig(): Promise<AiUsageConfig> {
  const value = await getRepositories().appConfig.getJson(CONFIG_KEY);
  const config = normalizeAiUsageConfig(value);
  return { ...config, apiKey: decryptSecret(config.apiKey) };
}

export async function saveAiUsageConfig(value: AiUsageConfig): Promise<AiUsageConfig> {
  const config = normalizeAiUsageConfig(value);
  const stored = { ...config, apiKey: config.apiKey ? encryptSecret(config.apiKey) : '' };
  await getRepositories().appConfig.upsertJson(CONFIG_KEY, stored as unknown as JsonValue);
  return config;
}

function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 7) return '*'.repeat(value.length);
  return `${value.slice(0, 3)}${'*'.repeat(value.length - 7)}${value.slice(-4)}`;
}

/** 展示用配置：apiKey 脱敏 */
export async function getAiUsageConfigForDisplay(): Promise<AiUsageConfig> {
  const config = await getAiUsageConfig();
  return {
    ...config,
    apiKey: maskSecret(config.apiKey),
    autoSwitchThresholdPercent: config.autoSwitchThresholdPercent ?? 5,
    paletteId: config.paletteId ?? DEFAULT_AI_USAGE_PALETTE_ID,
    ignoredIps: config.ignoredIps ?? [],
    sharePools: config.sharePools,
  };
}

/** 校验配置项，返回规范化后的配置 */
export async function updateAiUsageConfig(raw: unknown): Promise<AiUsageConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('配置格式错误');
  }
  const input = raw as Record<string, unknown>;
  if (input.baseUrl !== undefined && typeof input.baseUrl !== 'string') {
    throw new Error('sub2api 地址必须是文本');
  }
  if (input.apiKey !== undefined && typeof input.apiKey !== 'string') {
    throw new Error('API Key 必须是文本');
  }
  if (input.accounts !== undefined && !Array.isArray(input.accounts)) {
    throw new Error('账号列表必须是数组');
  }
  if (input.autoSwitchThresholdPercent !== undefined && (typeof input.autoSwitchThresholdPercent !== 'number' || !Number.isFinite(input.autoSwitchThresholdPercent) || input.autoSwitchThresholdPercent < 0 || input.autoSwitchThresholdPercent > 100)) {
    throw new Error('自动借车阈值必须是 0 到 100 之间的数值');
  }
  if (input.paletteId !== undefined && (typeof input.paletteId !== 'string' || !PALETTE_IDS.has(input.paletteId))) {
    throw new Error('3D 用量图配色不支持');
  }
  if (input.ignoredIps !== undefined && (!Array.isArray(input.ignoredIps) || input.ignoredIps.some((value) => typeof value !== 'string'))) {
    throw new Error('IP 过滤规则必须是文本列表');
  }
  if (Array.isArray(input.accounts) && input.accounts.some((account) => account && typeof account === 'object' && 'poolId' in account && account.poolId !== null && account.poolId !== '' && typeof account.poolId !== 'string')) {
    throw new Error('车辆所属共享池无效');
  }
  const current = await getAiUsageConfig();
  const sharePools = input.sharePools === undefined ? current.sharePools : assertSharePools(input.sharePools);
  const poolIds = new Set(sharePools.map((pool) => pool.id));
  // 未提交 poolId 时保留原归属；显式传空表示移出共享池。已删除的池不再保留成员。
  const accounts = Array.isArray(input.accounts) ? input.accounts.map((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const source = value as Record<string, unknown>;
    const entry: Record<string, unknown> = { ...source };
    delete entry.borrowingEnabled;
    const groupName = String(entry.groupName ?? entry.label ?? '').trim();
    const previous = current.accounts.find((account) => account.id === Number(entry.id) && account.groupName === groupName);
    const explicit = Object.prototype.hasOwnProperty.call(source, 'poolId');
    const requested = explicit
      ? (typeof source.poolId === 'string' && source.poolId.trim() ? source.poolId.trim() : undefined)
      : previous?.poolId;
    if (requested && !POOL_ID_PATTERN.test(requested)) throw new Error('车辆所属共享池无效');
    if (requested && !poolIds.has(requested)) {
      if (explicit) throw new Error('车辆加入了不存在的共享池');
      delete entry.poolId;
      return entry;
    }
    if (requested) entry.poolId = requested;
    else delete entry.poolId;
    return entry;
  }) : current.accounts;
  // apiKey 为空或为脱敏值时不覆盖原有凭证
  let apiKey = current.apiKey;
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
    const trimmed = input.apiKey.trim();
    if (!trimmed.includes('*')) apiKey = trimmed;
  }
  const config = normalizeAiUsageConfig({
    baseUrl: input.baseUrl !== undefined ? input.baseUrl : current.baseUrl,
    apiKey,
    accounts,
    sharePools,
    autoSwitchThresholdPercent: input.autoSwitchThresholdPercent ?? current.autoSwitchThresholdPercent,
    paletteId: input.paletteId ?? current.paletteId,
    ignoredIps: input.ignoredIps ?? current.ignoredIps,
  });
  const saved = await saveAiUsageConfig(config);
  return { ...saved, apiKey: maskSecret(saved.apiKey) };
}
