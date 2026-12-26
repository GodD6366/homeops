import { getRepositories } from '@/app/server/repositories';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { isIpExcluded, normalizeIpRule } from '@/app/server/ip-rules.server';
import {
  AiUsageManagementError, managementConfig, managementRequest, object, readManagementSnapshot,
} from '@/app/server/ai-usage-management-source.server';
import type { ManagementSnapshot } from '@/app/server/ai-usage-management-source.server';
import type { KeyPolicy } from '@/app/server/repositories/ai-usage.repository';
import type { AiUsageKeyEvent, AiUsageIpGroup, AiUsageManagedKey, AiUsageManagementData, AiUsageVehicle } from '@/app/types/ai-usage-management.type';
import { planHomeUpdate } from '@/app/ai-usage/home-policy';
import { sameSharePool } from '@/app/ai-usage/share-pool';
import type { AiUsageConfig } from '@/app/server/ai-usage-config.server';

const repository = () => getRepositories().aiUsage;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '换车操作失败';
const clearPending = { pendingFrom: null, pendingTo: null, pendingKind: null, pendingAt: null };

export function aiUsageJobsEnabled() {
  const value = process.env.APP_BACKGROUND_JOBS_ENABLED;
  return value === undefined ? process.env.NODE_ENV === 'production' : !['0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
}

function historyOf(policy: KeyPolicy): AiUsageKeyEvent[] {
  if (!Array.isArray(policy.history)) return [];
  return policy.history.flatMap((value) => {
    const item = object(value);
    return typeof item.at === 'number' && typeof item.kind === 'string' && typeof item.from === 'number' && typeof item.to === 'number' && typeof item.message === 'string'
      ? [{ at: item.at, kind: item.kind, from: item.from, to: item.to, message: item.message }] : [];
  });
}

/** IP 分组窗口：近 7 天。 */
export const IP_GROUP_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** 单 IP 是否命中过滤配置：IPv4/CIDR 用网段匹配，其余（IPv6）精确匹配。 */
export function isAiUsageIpIgnored(ip: string, ignoredIps: string[]): boolean {
  const address = ip.trim();
  if (!address) return false;
  if (isIpExcluded(address, ignoredIps)) return true;
  const lower = address.toLowerCase();
  return ignoredIps.some((rule) => normalizeIpRule(rule) === null && rule.trim().toLowerCase() === lower);
}

/**
 * 按 Key 最近使用 IP 汇总（仅统计 7 天内有使用记录、且记录到 IP 的 Key）。
 * 命中 ignoredIps 的 Key 不参与归组，只计入 ignoredKeys。
 * 同一 IP 下的 Key 按最近使用时间排序；分组按 Key 数量、再按最近使用时间排序。
 */
export function buildAiUsageIpGroups(
  keys: AiUsageManagedKey[],
  now = Date.now(),
  ignoredIps: string[] = [],
): { groups: AiUsageIpGroup[]; ignoredKeys: number } {
  const cutoff = now - IP_GROUP_WINDOW_MS;
  const groups = new Map<string, AiUsageIpGroup>();
  let ignoredKeys = 0;
  for (const key of keys) {
    const ip = key.lastUsedIp;
    const lastUsedAt = key.lastUsedAt;
    if (!ip || lastUsedAt === null || lastUsedAt < cutoff) continue;
    if (isAiUsageIpIgnored(ip, ignoredIps)) {
      ignoredKeys += 1;
      continue;
    }
    const group = groups.get(ip) ?? { ip, lastUsedAt: null, keys: [] };
    group.keys.push({ id: key.id, name: key.name, status: key.status, currentGroupId: key.currentGroupId, lastUsedAt });
    group.lastUsedAt = Math.max(group.lastUsedAt ?? 0, lastUsedAt);
    groups.set(ip, group);
  }
  const result = [...groups.values()]
    .map((group) => ({ ...group, keys: [...group.keys].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0)) }))
    .sort((a, b) => b.keys.length - a.keys.length || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0));
  return { groups: result, ignoredKeys };
}

export async function getAiUsageManagement(): Promise<AiUsageManagementData> {
  const { config, sourceId } = await managementConfig();
  const [snapshot, policies] = await Promise.all([
    readManagementSnapshot(config, true, true).catch((error): ManagementSnapshot => ({
      vehicles: [], keys: [], complete: false, issues: [errorMessage(error)],
    })),
    repository().list(sourceId),
  ]);
  const ids = new Set([...snapshot.keys.map((key) => key.id), ...policies.map((policy) => policy.keyId)]);
  const keys: AiUsageManagedKey[] = [...ids].map((id) => {
    const key = snapshot.keys.find((item) => item.id === id);
    const policy = policies.find((item) => item.keyId === id);
    const home = snapshot.vehicles.find((v) => v.groupId === (policy?.homeGroupId ?? key?.groupId));
    const current = snapshot.vehicles.find((v) => v.groupId === key?.groupId);
    const locked = home && current && borrowingBlocked(home, current) && policy?.pendingTo == null && policy?.state !== 'paused' && policy?.state !== 'error';
    return {
      id, name: key?.name ?? `Key #${id}`, status: key?.status ?? 'missing', currentGroupId: key?.groupId ?? null,
      homeGroupId: policy?.homeGroupId ?? key?.groupId ?? null, homeSaved: Boolean(policy), enabled: policy?.enabled ?? true,
      state: locked ? 'locked' : policy?.state ?? 'watching', message: !key ? 'Key 未找到或已移出监控分组' : locked ? policy?.state === 'locked' && policy.message ? policy.message : poolLockMessage(home, current) : policy?.message ?? null,
      updatedAt: policy ? Number(policy.updatedAt) : null, history: policy ? historyOf(policy) : [],
      lastUsedIp: key?.lastUsedIp ?? null, lastUsedAt: key?.lastUsedAt ?? null,
    };
  });
  const ipGroupResult = buildAiUsageIpGroups(keys, Date.now(), config.ignoredIps ?? []);
  return {
    autoSwitchThresholdPercent: config.autoSwitchThresholdPercent ?? 5,
    sourceId, vehicles: snapshot.vehicles, issues: snapshot.issues, backgroundJobsEnabled: aiUsageJobsEnabled(),
    keys,
    ipGroups: ipGroupResult.groups,
    ipGroupsIgnoredKeys: ipGroupResult.ignoredKeys,
  };
}

/** 回自己的车始终允许。借入、借出只发生在同一个共享池内。 */
function borrowingBlocked(home: AiUsageVehicle, current: AiUsageVehicle, target?: AiUsageVehicle) {
  if (target?.groupId === home.groupId) return false;
  if (!sameSharePool(home, current)) return true;
  return target ? !sameSharePool(home, target) : false;
}

function poolLockMessage(home: AiUsageVehicle, current: AiUsageVehicle) {
  if (current.groupId === home.groupId) return '未加入共享池：只能使用自己的车';
  if (!home.poolId) return '原车未加入共享池：等待后台归回自己的车，无需等待额度重置';
  return '已不在同一共享池：等待后台归回自己的车，无需等待额度重置';
}

/** 自动开关表示用户意愿；暂时不可执行只进入等待，不关闭策略。 */
export function automaticWaitingReason(current: AiUsageVehicle, home: AiUsageVehicle, now = Date.now()): string | null {
  for (const [label, vehicle] of [['当前车', current], ['原车', home]] as const) {
    if (!vehicle.automaticEligible) return `${label}暂不满足自动执行条件：${vehicle.reason ?? '等待车辆恢复可用'}`;
    if (vehicle.remaining === null || vehicle.resetsAt === null || vehicle.resetsAt <= now
      || vehicle.observedAt === null || now - vehicle.observedAt > 300_000 || vehicle.observedAt > now + 60_000) {
      return `${label}的 7 天额度缺失或过期，等待额度更新`;
    }
  }
  return current.platform !== home.platform ? '当前车与原车平台不兼容，等待配置调整' : null;
}

/** 只要是已确认的借车状态就继续检查回原车，不依赖自动借车开关。 */
function needsHomeReturn(policy: KeyPolicy) {
  return policy.expectedGroupId !== policy.homeGroupId && policy.state !== 'paused';
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60_000;

/** 找到本轮离开原车的已确认操作；连续借车不得改变离车时间。 */
function homeDepartureAt(policy: KeyPolicy): number | null {
  let departure: number | null = null;
  for (const event of historyOf(policy)) {
    if (event.to === policy.homeGroupId) departure = null;
    else if (event.from === policy.homeGroupId) departure = event.at;
  }
  return departure;
}

/** 回车看原车恢复，不受借车阈值及借用车额度影响。兼容旧手动记录缺少基准。 */
export function chooseHomeReturn(policy: KeyPolicy, current: AiUsageVehicle, home: AiUsageVehicle, now = Date.now()): AiUsageVehicle | null {
  if (policy.state === 'paused' || current.groupId === home.groupId || home.groupId !== policy.homeGroupId || home.accountId !== policy.homeAccountId
    || home.platform !== current.platform || automaticWaitingReason(home, home, now) || home.remaining! < 5) return null;
  const baseline = policy.homeResetAt === null ? null : Number(policy.homeResetAt);
  const oldWindowEnded = baseline !== null && now >= baseline && home.resetsAt! > baseline && home.observedAt! >= baseline;
  // OAuth 的 7 天新窗口起点已晚于本次离车，也能证明确实重置；
  // 不能把恢复后的下一次 reset 写为旧窗口基准，导致额外等待一周。
  const departure = homeDepartureAt(policy);
  const windowStartedAt = home.resetsAt! - SEVEN_DAYS_MS;
  const newWindowConfirmed = departure !== null && windowStartedAt >= departure && windowStartedAt <= now && home.observedAt! >= windowStartedAt;
  return oldWindowEnded || newWindowConfirmed ? home : null;
}

/** 纯决策函数：先回原车，再检查当前车，严格使用 7 天窗口。 */
export function chooseAutomaticVehicle(policy: KeyPolicy, current: AiUsageVehicle, vehicles: AiUsageVehicle[], now = Date.now(), threshold = 5): AiUsageVehicle | null {
  const home = vehicles.find((v) => v.groupId === policy.homeGroupId && v.accountId === policy.homeAccountId);
  if (!home) return null;
  const usable = (v: AiUsageVehicle) => sameSharePool(home, v) && v.available && v.automaticEligible && v.platform === current.platform && v.remaining !== null && v.remaining >= Math.max(5, threshold)
    && v.resetsAt !== null && v.resetsAt > now && v.observedAt !== null && now - v.observedAt <= 300_000 && v.observedAt <= now + 60_000;
  const returning = chooseHomeReturn(policy, current, home, now);
  if (returning) return returning;
  if (!policy.enabled || borrowingBlocked(home, current) || automaticWaitingReason(current, home, now)) return null;
  if (current.remaining === null || (threshold === 0 ? current.remaining > 0 : current.remaining >= threshold) || current.observedAt === null || now - current.observedAt > 300_000
    || current.resetsAt === null || current.resetsAt <= now) return null;
  return vehicles.filter((v) => v.groupId !== current.groupId && v.groupId !== policy.homeGroupId && usable(v))
    .sort((a, b) => b.remaining! - a.remaining!)[0] ?? null;
}

async function finish(policy: KeyPolicy, owner: string, message: string) {
  const to = policy.pendingTo!;
  const event = { at: Date.now(), kind: policy.pendingKind ?? 'reconcile', from: policy.pendingFrom!, to, message };
  await repository().update(policy, owner, {
    ...clearPending, expectedGroupId: to, ...(to === policy.homeGroupId ? { homeResetAt: null } : {}),
    state: 'success', message, history: [...historyOf(policy), event].slice(-50).map((entry) => ({ ...entry })),
  });
}

/** 崩溃/超时后的补偿只依据真实归属，绝不把请求发出当作切换成功。 */
async function reconcile(policy: KeyPolicy, owner: string, snapshot: ManagementSnapshot) {
  if (policy.pendingTo === null) return false;
  const current = snapshot.keys.find((key) => key.id === policy.keyId);
  if (!snapshot.complete || !current) throw new AiUsageManagementError(409, '无法核实上次换车，保留待核实状态');
  if (current.groupId === policy.pendingTo) {
    await finish(policy, owner, '已核实换车成功');
  } else if (current.groupId === policy.pendingFrom) {
    if (Date.now() - Number(policy.pendingAt ?? 0) < 60_000) throw new AiUsageManagementError(409, '上次请求结果待核实，请稍后刷新');
    await repository().update(policy, owner, { ...clearPending, state: 'error', message: '已核实上次换车未生效，可重试' });
  } else {
    await repository().update(policy, owner, { ...clearPending, enabled: false, state: 'paused', message: 'Key 归属发生外部变化，已暂停自动模式' });
  }
  return true;
}

async function performSwitch(config: AiUsageConfig, policy: KeyPolicy, owner: string, current: AiUsageVehicle, target: AiUsageVehicle, kind: 'manual' | 'automatic' | 'return' | 'lock-return', home: AiUsageVehicle) {
  // 在写入意图前再次核实配置，防止管理员已切换数据源而旧任务仍继续执行。
  const live = await managementConfig();
  if (live.sourceId !== policy.sourceId || JSON.stringify(live.config.accounts) !== JSON.stringify(config.accounts) || (live.config.autoSwitchThresholdPercent ?? 5) !== (config.autoSwitchThresholdPercent ?? 5)) throw new AiUsageManagementError(409, '监控配置已变化，请刷新重试');
  if (borrowingBlocked(home, current, target)) throw new AiUsageManagementError(409, '只能和同一共享池里的车互相借车，或回自己的车');
  await repository().update(policy, owner, {
    pendingFrom: current.groupId, pendingTo: target.groupId, pendingKind: kind, pendingAt: BigInt(Date.now()),
    // 手动离开原车也记录同一周窗口；连续换车不覆盖已有基准。
    ...((current.groupId === policy.homeGroupId || policy.homeResetAt === null) && target.groupId !== policy.homeGroupId
      ? { homeResetAt: home.resetsAt !== null ? BigInt(home.resetsAt) : null } : {}),
    state: 'pending', message: '换车请求待核实',
  }, true);
  const pending = (await repository().get(policy.sourceId, policy.keyId))!;
  // 手动关闭会增加版本号；自动任务在请求发出前再次核对，避免覆盖关闭决定。
  await repository().update(policy, owner, {}, true);
  let failure: string | null = null;
  try { await managementRequest(config, `/admin/api-keys/${policy.keyId}`, target.groupId); }
  catch (error) { failure = errorMessage(error); }
  try {
    const verification = await readManagementSnapshot(config, false);
    const actual = verification.keys.find((key) => key.id === policy.keyId);
    if (verification.complete && actual?.groupId === target.groupId) {
      await finish(pending, owner, kind === 'lock-return' ? '已离开共享池，已归回自己的车' : kind === 'return' ? '原车额度重置，已自动回车' : kind === 'manual' ? target.groupId === policy.homeGroupId ? '已手动回原车，自动借车已关闭' : '手动换车成功，自动借车已关闭；原车周额度重置后自动回车' : '7 天额度不足，已在共享池内自动换车');
      return;
    }
  } catch { /* 保留 pending 意图，下一次检查先核实再决定是否重试。 */ }
  await repository().update(pending, owner, { message: failure ?? '请求已完成但归属尚未确认，等待下次核实' });
  throw new AiUsageManagementError(502, failure ?? '换车结果待核实，请稍后刷新');
}

async function contextForKey(keyId: number, expectedSource: string) {
  const context = await managementConfig();
  if (context.sourceId !== expectedSource) throw new AiUsageManagementError(409, '数据源已变更，请刷新后操作');
  const existing = await repository().get(context.sourceId, keyId);
  return { ...context, existing };
}

async function withKeyLock<T>(sourceId: string, keyId: number, fn: (owner: string, policy: KeyPolicy) => Promise<T>) {
  const owner = await repository().acquire(sourceId, keyId);
  if (!owner) throw new AiUsageManagementError(409, '该 Key 正在执行操作，请稍后重试');
  try { return await fn(owner, (await repository().get(sourceId, keyId))!); }
  catch (error) {
    const latest = await repository().get(sourceId, keyId);
    if (latest) await repository().update(latest, owner, { state: latest.pendingTo === null ? 'error' : 'pending', message: errorMessage(error) }).catch(() => {});
    throw error;
  }
  finally { await repository().release(sourceId, keyId, owner); }
}

/** 原车按分组认；监控账号 ID 变更但分组仍唯一时，沿用该车并在调用方回写账号。 */
export function resolveHomeVehicle(homeGroupId: number, homeAccountId: number, vehicles: AiUsageVehicle[]) {
  const exact = vehicles.find((vehicle) => vehicle.groupId === homeGroupId && vehicle.accountId === homeAccountId);
  if (exact) return { home: exact, accountChanged: false };
  const sameGroup = vehicles.filter((vehicle) => vehicle.groupId === homeGroupId);
  if (sameGroup.length === 1) return { home: sameGroup[0], accountChanged: sameGroup[0].accountId !== homeAccountId };
  return { home: null, accountChanged: false };
}

export async function updateAiUsageKeyPolicy(keyId: number, sourceId: string, enabled: boolean, homeGroupId: number) {
  const { config, existing } = await contextForKey(keyId, sourceId);
  // 关闭自动模式即使上游不可达也必须能落盘；原车有变化时继续往下写。
  if (!enabled && existing) {
    await repository().disable(sourceId, keyId);
    if (existing.homeGroupId === homeGroupId) return { message: '自动借车已关闭，原车保持不变' };
  }
  return withEnsuredKey(config, sourceId, keyId, async (owner, policy, snapshot) => {
    if (await reconcile(policy, owner, snapshot)) throw new AiUsageManagementError(409, '已处理上次操作，请刷新后修改策略');
    const key = snapshot.keys.find((key) => key.id === keyId);
    const home = snapshot.vehicles.find((v) => v.groupId === homeGroupId);
    const current = snapshot.vehicles.find((v) => v.groupId === key?.groupId);
    if (!snapshot.complete || !key || !home || !current) throw new AiUsageManagementError(409, '车辆或 Key 信息不完整，请刷新');
    if (enabled && !home.poolId) throw new AiUsageManagementError(409, '自己的车未加入共享池，不能开启自动借车');
    const now = Date.now();
    const homeChanged = policy.homeGroupId !== home.groupId;
    const plan = planHomeUpdate({
      enabled,
      homeChanged,
      firstSave: !existing,
      onHome: current.groupId === home.groupId,
      samePool: sameSharePool(home, current),
      homeName: home.name,
      waitingReason: key.status !== 'active' ? 'Key 暂不可用，等待恢复' : automaticWaitingReason(current, home, now),
      previousResetAt: policy.homeResetAt === null ? null : Number(policy.homeResetAt),
      nextResetAt: home.resetsAt !== null && home.resetsAt > now ? home.resetsAt : null,
    });
    const history = homeChanged
      ? [...historyOf(policy), { at: now, kind: 'home', from: policy.homeGroupId, to: home.groupId, message: plan.message }].slice(-50)
      : undefined;
    await repository().update(policy, owner, {
      enabled, homeGroupId: home.groupId, homeAccountId: home.accountId,
      homeResetAt: plan.homeResetAt === null ? null : BigInt(plan.homeResetAt),
      expectedGroupId: current.groupId,
      version: { increment: 1 }, state: plan.state, message: plan.message,
      ...(history ? { history: history.map((entry) => ({ ...entry })) } : {}),
    }, true);
    return { message: plan.message };
  });
}

async function withEnsuredKey<T>(config: AiUsageConfig, sourceId: string, keyId: number, fn: (owner: string, policy: KeyPolicy, snapshot: ManagementSnapshot) => Promise<T>) {
  if (!(await repository().get(sourceId, keyId))) {
    const snapshot = await readManagementSnapshot(config);
    const key = snapshot.keys.find((k) => k.id === keyId);
    const vehicle = snapshot.vehicles.find((v) => v.groupId === key?.groupId);
    if (!snapshot.complete || !key || !vehicle) throw new AiUsageManagementError(404, '未找到可管理的 Key');
    await repository().ensure(sourceId, keyId, vehicle.groupId, vehicle.accountId);
  }
  return withKeyLock(sourceId, keyId, async (owner, policy) => fn(owner, policy, await readManagementSnapshot(config)));
}

export async function switchAiUsageKey(keyId: number, sourceId: string, targetGroupId: number, expectedHomeGroupId?: number) {
  const { config, existing } = await contextForKey(keyId, sourceId);
  if (existing) await repository().disable(sourceId, keyId);
  return withEnsuredKey(config, sourceId, keyId, async (owner, initial, snapshot) => {
    await repository().disable(sourceId, keyId);
    const policy = (await repository().get(sourceId, keyId))!;
    if (expectedHomeGroupId !== undefined && (policy.homeGroupId !== expectedHomeGroupId || targetGroupId !== expectedHomeGroupId)) throw new AiUsageManagementError(409, '自己的车已变更，请刷新后重新回车');
    if (await reconcile(policy, owner, snapshot)) throw new AiUsageManagementError(409, '已核实上次操作，自动已关闭，请刷新后重试');
    const key = snapshot.keys.find((k) => k.id === keyId);
    const current = snapshot.vehicles.find((v) => v.groupId === key?.groupId);
    const target = snapshot.vehicles.find((v) => v.groupId === targetGroupId);
    if (!snapshot.complete || !current || !target || !target.available || !current.platform || target.platform !== current.platform || key?.status !== 'active') {
      await repository().update(initial, owner, { state: 'error', message: '自动借车已关闭；Key 或目标分组不可用，未换车' });
      throw new AiUsageManagementError(400, '自动借车已关闭；Key 或目标分组不可用');
    }
    if (current.groupId === target.groupId) {
      await repository().update(policy, owner, { expectedGroupId: current.groupId, state: 'idle', message: '已在目标车，自动借车已关闭' });
      return;
    }
    const home = snapshot.vehicles.find((v) => v.groupId === policy.homeGroupId && v.accountId === policy.homeAccountId);
    if (!home) throw new AiUsageManagementError(409, '原车配置缺失，请先修正原车设置');
    await performSwitch(config, policy, owner, current, target, 'manual', home);
  });
}

/** 一轮后台巡检，公共 GET 绝不调用此函数。 */
export async function runAiUsageAutoSwitchOnce() {
  if (!aiUsageJobsEnabled() || !(await isFeatureEnabled('aiUsage'))) return;
  const { config, sourceId } = await managementConfig();
  const threshold = config.autoSwitchThresholdPercent ?? 5;
  // 新 Key 默认开启：只在完整归属快照下建立策略，已有手动关闭永不覆盖。
  const discovered = await readManagementSnapshot(config, false);
  if (discovered.complete) {
    const known = new Set((await repository().list(sourceId)).map((policy) => policy.keyId));
    for (const key of discovered.keys) {
      const vehicle = discovered.vehicles.find((item) => item.groupId === key.groupId);
      if (!known.has(key.id) && vehicle) await repository().ensure(sourceId, key.id, vehicle.groupId, vehicle.accountId);
    }
  }
  const policies = (await repository().list(sourceId)).filter((p) => p.enabled || needsHomeReturn(p) || p.pendingTo !== null);
  if (policies.length === 0) return;
  // 同一轮共用额度快照，逐 Key 只重新核实归属；避免按 Key 重复查询所有账号额度。
  const usage = await readManagementSnapshot(config);
  for (const item of policies) {
    try {
      await withKeyLock(sourceId, item.keyId, async (owner, policy) => {
        if (!policy.enabled && !needsHomeReturn(policy) && policy.pendingTo === null) return;
        const snapshot = await readManagementSnapshot(config, false);
        snapshot.vehicles = snapshot.vehicles.map((vehicle) => {
          const observed = usage.vehicles.find((v) => v.groupId === vehicle.groupId && v.accountId === vehicle.accountId);
          return { ...vehicle, remaining: observed?.remaining ?? null, resetsAt: observed?.resetsAt ?? null, observedAt: observed?.observedAt ?? null };
        });
        if (await reconcile(policy, owner, snapshot)) return;
        if (!policy.enabled && !needsHomeReturn(policy)) return;
        if (!snapshot.complete) {
          await repository().update(policy, owner, { state: 'waiting', message: '分组数据不完整，暂不执行换车' }); return;
        }
        const key = snapshot.keys.find((k) => k.id === policy.keyId);
        const current = snapshot.vehicles.find((v) => v.groupId === key?.groupId);
        const resolved = resolveHomeVehicle(policy.homeGroupId, policy.homeAccountId, snapshot.vehicles);
        const home = resolved.home;
        if (home && resolved.accountChanged) {
          await repository().update(policy, owner, { homeAccountId: home.accountId }, true);
          policy.homeAccountId = home.accountId;
        }
        if (!key || !current || !home || key.groupId !== policy.expectedGroupId) {
          await repository().update(policy, owner, { enabled: false, state: 'paused', message: 'Key、原车配置或实际归属已变化，自动模式已暂停' }); return;
        }
        if (key.status !== 'active') {
          await repository().update(policy, owner, { state: 'waiting', message: 'Key 暂不可用，等待恢复后继续检查' }); return;
        }
        // 离开共享池优先于额度判断：召回自己的成员，也将外来访客送回原车。
        if (borrowingBlocked(home, current)) {
          if (current.groupId !== home.groupId) {
            if (!home.available || !current.platform || current.platform !== home.platform) {
              await repository().update(policy, owner, { state: 'locked', message: '已不在同一共享池：等待原车恢复可用后归回，不再借车' }); return;
            }
            await performSwitch(config, policy, owner, current, home, 'lock-return', home); return;
          }
          await repository().update(policy, owner, { state: 'locked', message: '未加入共享池：只能使用自己的车，自动借车不执行' }); return;
        }
        const homeWaiting = automaticWaitingReason(home, home);
        // 先判断恢复，再补缺失基准，避免丢掉已经发生的重置。
        const returning = chooseHomeReturn(policy, current, home);
        if (returning) {
          await performSwitch(config, policy, owner, current, returning, 'return', home); return;
        }
        if (current.groupId !== home.groupId && policy.homeResetAt === null && home.resetsAt !== null) {
          const homeResetAt = BigInt(home.resetsAt);
          await repository().update(policy, owner, { homeResetAt }, true);
          policy.homeResetAt = homeResetAt;
        }
        if (!policy.enabled) {
          await repository().update(policy, owner, { state: 'returning', message: homeWaiting
            ? `自动借车已关闭；${homeWaiting}，恢复后继续检查回原车`
            : `自动借车已关闭，等待原车周额度重置并恢复至至少 5% 后自动回车` }); return;
        }
        const waitingReason = automaticWaitingReason(current, home);
        if (waitingReason) {
          await repository().update(policy, owner, { state: 'waiting', message: `自动借车保持开启；${waitingReason}` }); return;
        }
        const target = chooseAutomaticVehicle(policy, current, snapshot.vehicles, Date.now(), threshold);
        if (target) {
          await performSwitch(config, policy, owner, current, target, target.groupId === policy.homeGroupId ? 'return' : 'automatic', home);
        } else {
          const waiting = current.remaining === null || (threshold === 0 ? current.remaining === 0 : current.remaining < threshold);
          await repository().update(policy, owner, { state: waiting ? 'waiting' : 'watching', message: current.remaining === null ? '7 天额度缺失或过期，等待更新' : waiting ? '等待可用车辆' : '额度充足，继续监控' });
        }
      });
    } catch (error) {
      // 仅记录 Key ID 与经过脱敏的本地错误，不记录管理 Key 或上游响应体。
      console.error(`[ai-usage] Key #${item.keyId} 巡检未完成:`, errorMessage(error));
    }
  }
}

const runtime = globalThis as unknown as { __aiUsageWorker?: { timer: ReturnType<typeof setInterval>; running: boolean } };
export function ensureAiUsageAutoSwitchWorker() {
  if (runtime.__aiUsageWorker) return;
  const tick = async () => {
    const state = runtime.__aiUsageWorker;
    if (!state || state.running) return;
    state.running = true;
    try { await runAiUsageAutoSwitchOnce(); }
    catch (error) { console.error('[ai-usage] 自动换车巡检失败:', errorMessage(error)); }
    finally { state.running = false; }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  runtime.__aiUsageWorker = { timer, running: false };
  void tick();
}
