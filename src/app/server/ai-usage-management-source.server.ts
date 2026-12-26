import { createHash } from 'node:crypto';

import { resolveSharePool } from '@/app/ai-usage/share-pool';
import { getAiUsageConfig } from '@/app/server/ai-usage-config.server';
import type { AiUsageConfig } from '@/app/server/ai-usage-config.server';
import type { AiUsageVehicle } from '@/app/types/ai-usage-management.type';

export const USAGE_FRESHNESS_MS = 5 * 60_000;
export const object = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const positive = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
const date = (value: unknown): number | null => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;

export class AiUsageManagementError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

/** 独立读取配置：数据库错误不得悄悄切换到默认数据源执行写入。 */
export async function managementConfig() {
  const config = await getAiUsageConfig();
  if (!URL.canParse(config.baseUrl)) throw new AiUsageManagementError(400, '请先配置数据源地址');
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new AiUsageManagementError(400, '数据源地址必须是无凭证、无查询参数的 HTTP 地址');
  const sourceId = createHash('sha256').update(url.toString().replace(/\/+$/, '')).digest('hex');
  return { config, sourceId };
}

/** 只读取或更新分组；上游返回体可能含密钥，不透传、不记录原始响应。 */
export async function managementRequest(config: AiUsageConfig, path: string, groupId?: number): Promise<unknown> {
  if (!config.apiKey) throw new AiUsageManagementError(400, '请先配置 sub2api 管理 API Key');
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      method: groupId === undefined ? 'GET' : 'PUT',
      headers: { 'x-api-key': config.apiKey, 'Content-Type': 'application/json' },
      ...(groupId === undefined ? {} : { body: JSON.stringify({ group_id: groupId }) }),
      signal: AbortSignal.timeout(15_000), cache: 'no-store', redirect: 'error',
    });
  } catch { throw new AiUsageManagementError(502, '数据源网络异常或超时，需核实实际归属'); }
  if (!response.ok) throw new AiUsageManagementError(502, `数据源请求失败（HTTP ${response.status}）${response.status === 404 || response.status === 405 ? '，请确认部署版本支持 Key 分组管理接口' : ''}`);
  let body: Record<string, unknown>;
  try { body = object(await response.json()); }
  catch { throw new AiUsageManagementError(502, '数据源响应不是有效 JSON'); }
  if (body.code !== 0) throw new AiUsageManagementError(502, '数据源拒绝操作，请检查 Key 状态和目标分组权限');
  return body.data;
}

async function pages(config: AiUsageConfig, path: string): Promise<Record<string, unknown>[]> {
  const items: Record<string, unknown>[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 100; page++) {
    const result = object(await managementRequest(config, `${path}${path.includes('?') ? '&' : '?'}page=${page}&page_size=100`));
    if (!Array.isArray(result.items)) throw new AiUsageManagementError(502, '数据源列表格式不正确');
    for (const value of result.items) {
      const row = object(value);
      const id = positive(row.id);
      if (id === null || seen.has(id)) throw new AiUsageManagementError(502, '数据源分页包含无效或重复 ID');
      seen.add(id); items.push(row);
    }
    if (result.items.length < 100 || (typeof result.total === 'number' && items.length >= result.total)) return items;
  }
  throw new AiUsageManagementError(502, '数据源分页超出限制，未执行换车');
}

export interface SourceKey {
  id: number;
  name: string;
  status: string;
  groupId: number;
  /** Key 归属用户（用于拉取最近使用 IP） */
  userId: number | null;
  /** sub2api 记录的 Key 最近使用 IP */
  lastUsedIp: string | null;
  /** sub2api 记录的 Key 最近使用时间（毫秒） */
  lastUsedAt: number | null;
}
export interface ManagementSnapshot {
  vehicles: AiUsageVehicle[];
  keys: SourceKey[];
  issues: string[];
  complete: boolean;
}

/** 严格解析窗口：缺失不能变成 0% 使用量；过期窗口不能作为可用车。 */
export function parseManagementWindow(raw: unknown, now = Date.now()) {
  const value = object(raw);
  const window = object(value.seven_day);
  const usage = window.utilization;
  const resetsAt = date(window.resets_at);
  const observedAt = date(value.updated_at);
  const valid = typeof usage === 'number' && Number.isFinite(usage) && usage >= 0 && usage <= 100
    && resetsAt !== null && resetsAt > now && observedAt !== null && observedAt <= now + 60_000 && now - observedAt <= USAGE_FRESHNESS_MS;
  return { remaining: valid ? 100 - usage : null, resetsAt, observedAt };
}

export async function readManagementSnapshot(config: AiUsageConfig, includeUsage = true, includeKeyIps = false): Promise<ManagementSnapshot> {
  const accounts = await pages(config, '/admin/accounts');
  const vehicles: AiUsageVehicle[] = [];
  const keys: SourceKey[] = [];
  const issues: string[] = [];
  let complete = true;
  const discovered = new Set<number>();
  for (const configured of config.accounts) {
    const account = accounts.find((row) => row.id === configured.id);
    const memberships = Array.isArray(account?.account_groups) ? account.account_groups.map(object) : [];
    const matches = memberships.filter((row) => object(row.group).name === configured.groupName);
    if (matches.length !== 1 || !positive(matches[0].group_id)) { issues.push(`「${configured.groupName}」无法唯一匹配账号分组`); complete = false; continue; }
    const groupId = matches[0].group_id as number;
    const pool = resolveSharePool(configured.poolId, config.sharePools);
    if (discovered.has(groupId)) {
      issues.push(`「${configured.groupName}」配置重复，不能自动选择`);
      const prior = vehicles.find((v) => v.groupId === groupId);
      if (prior) {
        if (prior.poolId !== pool.poolId) { prior.poolId = null; prior.poolName = null; }
        prior.automaticEligible = false;
        prior.reason = '分组配置重复，自动模式将等待配置修正';
      }
      continue;
    }
    discovered.add(groupId);
    const group = object(matches[0].group);
    // API Key 账号不参与周额度判断，也不影响 OAuth 账号的自动换车资格。
    const members = accounts.filter((row) => row.type === 'oauth' && row.platform === account?.platform && row.status === 'active' && row.schedulable === true && Array.isArray(row.account_groups) && row.account_groups.some((v) => object(v).group_id === groupId));
    const platform = typeof group.platform === 'string' ? group.platform : '';
    const available = group.status === 'active' && account?.status === 'active' && account.schedulable === true
      && platform === account.platform && platform === 'openai';
    const isOAuth = account?.type === 'oauth';
    const automaticEligible = available && isOAuth && members.length === 1;
    const vehicle: AiUsageVehicle = {
      groupId, accountId: configured.id, name: configured.groupName, platform, available, automaticEligible,
      poolId: pool.poolId, poolName: pool.poolName,
      reason: !available ? '分组或监控账号未启用，或平台不兼容' : !isOAuth ? '自动换车仅监控 OAuth 账号，请调整监控账号' : !automaticEligible ? '分组存在多个可调度 OAuth 账号，等待 OAuth 额度归属明确后自动执行' : null, remaining: null, resetsAt: null, observedAt: null,
    };
    if (includeUsage && isOAuth) {
      try { Object.assign(vehicle, parseManagementWindow(await managementRequest(config, `/admin/accounts/${configured.id}/usage`))); }
      catch { vehicle.reason = '额度读取失败'; }
      if (vehicle.remaining === null) vehicle.reason ??= '7 天额度缺失或已过期';
    }
    vehicles.push(vehicle);
    try {
      for (const key of await pages(config, `/admin/groups/${groupId}/api-keys`)) {
        if (keys.some((item) => item.id === key.id)) throw new Error('Key 归属冲突');
        keys.push({
          id: key.id as number,
          name: typeof key.name === 'string' ? key.name : `Key #${key.id}`,
          status: typeof key.status === 'string' ? key.status : 'unknown',
          groupId,
          userId: positive(key.user_id),
          lastUsedIp: typeof key.last_used_ip === 'string' && key.last_used_ip.trim() ? key.last_used_ip.trim() : null,
          lastUsedAt: date(key.last_used_at),
        });
      }
    } catch { complete = false; issues.push(`「${configured.groupName}」Key 列表读取失败或归属冲突`); }
  }
  // 最近使用 IP 只在用户维度接口返回（分组接口不含该字段），仅管理页读取时补齐。
  if (includeKeyIps && keys.length > 0) await attachKeyIps(config, keys);
  return { vehicles, keys, issues, complete };
}

/** 从每个 Key 归属用户的 Key 列表里补齐最近使用 IP；单个用户失败只影响 IP 归组。 */
async function attachKeyIps(config: AiUsageConfig, keys: SourceKey[]): Promise<void> {
  const userIds = [...new Set(keys.map((key) => key.userId).filter((id): id is number => id !== null))];
  const resolved = new Map<number, string>();
  await Promise.all(userIds.map(async (userId) => {
    try {
      for (const row of await pages(config, `/admin/users/${userId}/api-keys`)) {
        const id = positive(row.id);
        const ip = typeof row.last_used_ip === 'string' && row.last_used_ip.trim() ? row.last_used_ip.trim() : null;
        if (id !== null && ip) resolved.set(id, ip);
      }
    } catch { /* 忽略：缺少 IP 只是不能归组 */ }
  }));
  for (const key of keys) key.lastUsedIp = resolved.get(key.id) ?? null;
}
