import { randomUUID } from 'node:crypto';

import type { AiUsageKeyPolicy, Prisma } from '@/generated/sqlite';
import type { DatabaseClient } from '@/app/server/repositories/types';

export type KeyPolicy = AiUsageKeyPolicy;
const LEASE_MS = 120_000;
/**
 * 单次 Prisma 批量事务的最大行数：全量回填时小时/天快照可达数万行，
 * 一次提交会超时或超出驱动包体上限，必须分片顺序提交。
 */
const UPSERT_CHUNK_SIZE = 500;

function chunkRows<TRow>(rows: TRow[]): TRow[][] {
  const chunks: TRow[][] = [];
  for (let index = 0; index < rows.length; index += UPSERT_CHUNK_SIZE) {
    chunks.push(rows.slice(index, index + UPSERT_CHUNK_SIZE));
  }
  return chunks;
}

/** T+1 天维度快照行（keyId + 上海日期唯一）。 */
export interface AiUsageDailyStatInput {
  keyId: number;
  /** `YYYY-MM-DD`（Asia/Shanghai） */
  day: string;
  requests: number;
  tokens: bigint;
  cost: number;
}

export interface AiUsageDailyStatRow extends AiUsageDailyStatInput {
  updatedAt: bigint;
}

/** 小时维度快照行（keyId + `YYYY-MM-DD HH:00` 唯一）。 */
export interface AiUsageHourlyStatInput {
  keyId: number;
  /** `YYYY-MM-DD HH:00`（Asia/Shanghai） */
  bucket: string;
  requests: number;
  tokens: bigint;
  cost: number;
}

export interface AiUsageHourlyStatRow extends AiUsageHourlyStatInput {
  updatedAt: bigint;
}

/** 全平台天维度快照行。 */
export interface AiUsagePlatformDailyStatInput {
  /** `YYYY-MM-DD`（Asia/Shanghai） */
  day: string;
  requests: number;
  tokens: bigint;
  cost: number;
}

export interface AiUsagePlatformDailyStatRow extends AiUsagePlatformDailyStatInput {
  updatedAt: bigint;
}

/** 账号天维度快照行。 */
export interface AiUsageAccountDailyStatInput {
  accountId: number;
  /** `YYYY-MM-DD`（Asia/Shanghai） */
  day: string;
  requests: number;
  tokens: bigint;
  cost: number;
  actualCost: number;
  userCost: number;
}

export interface AiUsageAccountDailyStatRow extends AiUsageAccountDailyStatInput {
  updatedAt: bigint;
}

/** 全平台模型天维度快照行。 */
export interface AiUsageModelDailyStatInput {
  /** `YYYY-MM-DD`（Asia/Shanghai） */
  day: string;
  model: string;
  requests: number;
  inputTokens: bigint;
  outputTokens: bigint;
  cacheCreationTokens: bigint;
  cacheReadTokens: bigint;
  totalTokens: bigint;
  cost: number;
  actualCost: number;
}

export interface AiUsageModelDailyStatRow extends AiUsageModelDailyStatInput {
  updatedAt: bigint;
}

/** 换车状态持久化；通过条件更新取得跨进程租约，不在网络请求期间持有事务。 */
export class AiUsageRepository {
  constructor(private readonly db: DatabaseClient) {}

  /** 分片提交批量 upsert，避免单次事务过大。 */
  private async commit<TRow>(rows: TRow[], build: (row: TRow) => Prisma.PrismaPromise<unknown>): Promise<void> {
    for (const batch of chunkRows(rows)) {
      await this.db.$transaction(batch.map(build));
    }
  }

  list(sourceId: string) {
    return this.db.aiUsageKeyPolicy.findMany({ where: { sourceId }, orderBy: { keyId: 'asc' } });
  }

  get(sourceId: string, keyId: number) {
    return this.db.aiUsageKeyPolicy.findUnique({ where: { sourceId_keyId: { sourceId, keyId } } });
  }

  async ensure(sourceId: string, keyId: number, groupId: number, accountId: number) {
    return this.db.aiUsageKeyPolicy.upsert({
      where: { sourceId_keyId: { sourceId, keyId } },
      create: { sourceId, keyId, homeGroupId: groupId, homeAccountId: accountId, expectedGroupId: groupId, enabled: true, state: 'watching', message: '自动借车已默认开启', history: [], updatedAt: BigInt(Date.now()) },
      update: {},
    });
  }

  /** 手动操作先落盘关闭自动；正在执行的任务也不能覆盖这一决定。 */
  async disable(sourceId: string, keyId: number) {
    await this.db.aiUsageKeyPolicy.update({
      where: { sourceId_keyId: { sourceId, keyId } },
      data: { enabled: false, version: { increment: 1 }, updatedAt: BigInt(Date.now()) },
    });
    await this.db.aiUsageKeyPolicy.updateMany({
      where: { sourceId, keyId, enabled: false, pendingTo: null },
      data: { state: 'idle', message: '自动借车已关闭' },
    });
  }

  async acquire(sourceId: string, keyId: number) {
    const owner = randomUUID();
    const now = BigInt(Date.now());
    const result = await this.db.aiUsageKeyPolicy.updateMany({
      where: { sourceId, keyId, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] },
      data: { leaseOwner: owner, leaseUntil: now + BigInt(LEASE_MS) },
    });
    return result.count === 1 ? owner : null;
  }

  async release(sourceId: string, keyId: number, owner: string) {
    await this.db.aiUsageKeyPolicy.updateMany({ where: { sourceId, keyId, leaseOwner: owner }, data: { leaseOwner: null, leaseUntil: null } });
  }

  /** version 防止手动关闭/改策略与自动发起请求竞争；租约失效的旧执行者不得写入。 */
  async update(policy: KeyPolicy, owner: string, data: Prisma.AiUsageKeyPolicyUpdateManyMutationInput, checkVersion = false) {
    const now = BigInt(Date.now());
    const result = await this.db.aiUsageKeyPolicy.updateMany({
      where: { sourceId: policy.sourceId, keyId: policy.keyId, leaseOwner: owner, leaseUntil: { gt: now }, ...(checkVersion ? { version: policy.version } : {}) },
      data: { ...data, updatedAt: now, leaseUntil: now + BigInt(LEASE_MS) },
    });
    if (result.count !== 1) throw new Error('Key 状态已变更或操作租约已到期，请刷新后重试');
  }

  /**
   * 写入 T+1 天维度快照：按 (sourceId, keyId, day) 唯一键覆盖，已存在的日期以最新快照为准。
   * sub2api 按 Key 明细只保留约 90 天，本地快照全量累积历史。
   */
  async upsertDailyStats(sourceId: string, rows: AiUsageDailyStatInput[]): Promise<void> {
    if (rows.length === 0) return;
    const updatedAt = BigInt(Date.now());
    await this.commit(rows, (row) => this.db.aiUsageDailyStat.upsert({
      where: { sourceId_keyId_day: { sourceId, keyId: row.keyId, day: row.day } },
      create: { ...row, sourceId, updatedAt },
      update: { requests: row.requests, tokens: row.tokens, cost: row.cost, updatedAt },
    }));
  }

  /**
   * 读取 day >= since 的按 Key 天快照。
   * 历史遗留行（sourceId=''，迁移前写入）在对应 (keyId, day) 已有正式行时被忽略，
   * 避免同一 keyId 在不同数据源下混用或重复计入。
   */
  async listDailyStatsSince(sourceId: string, since: string): Promise<AiUsageDailyStatRow[]> {
    const rows = await this.db.aiUsageDailyStat.findMany({
      where: { day: { gte: since }, OR: [{ sourceId }, { sourceId: '' }] },
      orderBy: [{ day: 'asc' }, { keyId: 'asc' }],
    });
    const seen = new Set<string>();
    const result: AiUsageDailyStatRow[] = [];
    for (const row of [...rows].sort((left, right) => Number(left.sourceId === '') - Number(right.sourceId === ''))) {
      const identity = `${row.keyId}:${row.day}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      result.push({
        keyId: row.keyId,
        day: row.day,
        requests: row.requests,
        tokens: row.tokens,
        cost: row.cost,
        updatedAt: row.updatedAt,
      });
    }
    return result.sort((left, right) => left.day.localeCompare(right.day) || left.keyId - right.keyId);
  }

  /** 把迁移前的遗留行（sourceId=''）认领到当前数据源；返回认领行数。 */
  async claimLegacyDailyStats(sourceId: string): Promise<number> {
    const legacy = await this.db.aiUsageDailyStat.findMany({ where: { sourceId: '' } });
    if (legacy.length === 0) return 0;
    const current = await this.db.aiUsageDailyStat.findMany({
      where: { sourceId, keyId: { in: [...new Set(legacy.map((row) => row.keyId))] } },
      select: { keyId: true, day: true },
    });
    const existing = new Set(current.map((row) => `${row.keyId}:${row.day}`));
    const claimable = legacy.filter((row) => !existing.has(`${row.keyId}:${row.day}`));
    if (claimable.length > 0) {
      await this.db.$transaction(
        claimable.map((row) => this.db.aiUsageDailyStat.update({
          where: { id: row.id },
          data: { sourceId, updatedAt: BigInt(Date.now()) },
        })),
      );
    }
    // 已被正式行覆盖的遗留行直接删除，保持 (keyId, day) 单行。
    await this.db.aiUsageDailyStat.deleteMany({ where: { sourceId: '' } });
    return claimable.length;
  }

  /** 写入按 Key 小时快照（bucket = `YYYY-MM-DD HH:00`）。 */
  async upsertHourlyStats(sourceId: string, rows: AiUsageHourlyStatInput[]): Promise<void> {
    if (rows.length === 0) return;
    const updatedAt = BigInt(Date.now());
    await this.commit(rows, (row) => this.db.aiUsageHourlyStat.upsert({
      where: { sourceId_keyId_bucket: { sourceId, keyId: row.keyId, bucket: row.bucket } },
      create: { ...row, sourceId, updatedAt },
      update: { requests: row.requests, tokens: row.tokens, cost: row.cost, updatedAt },
    }));
  }

  /** 读取 bucket >= since 的按 Key 小时快照（升序）。 */
  async listHourlyStatsSince(sourceId: string, since: string): Promise<AiUsageHourlyStatRow[]> {
    const rows = await this.db.aiUsageHourlyStat.findMany({
      where: { sourceId, bucket: { gte: since } },
      orderBy: [{ bucket: 'asc' }, { keyId: 'asc' }],
    });
    return rows.map((row) => ({
      keyId: row.keyId,
      bucket: row.bucket,
      requests: row.requests,
      tokens: row.tokens,
      cost: row.cost,
      updatedAt: row.updatedAt,
    }));
  }

  /** 写入全平台天快照。 */
  async upsertPlatformDailyStats(sourceId: string, rows: AiUsagePlatformDailyStatInput[]): Promise<void> {
    if (rows.length === 0) return;
    const updatedAt = BigInt(Date.now());
    await this.commit(rows, (row) => this.db.aiUsagePlatformDailyStat.upsert({
      where: { sourceId_day: { sourceId, day: row.day } },
      create: { ...row, sourceId, updatedAt },
      update: { requests: row.requests, tokens: row.tokens, cost: row.cost, updatedAt },
    }));
  }

  /** 读取 day >= since 的全平台天快照（升序）。 */
  async listPlatformDailyStatsSince(sourceId: string, since: string): Promise<AiUsagePlatformDailyStatRow[]> {
    const rows = await this.db.aiUsagePlatformDailyStat.findMany({
      where: { sourceId, day: { gte: since } },
      orderBy: { day: 'asc' },
    });
    return rows.map((row) => ({
      day: row.day,
      requests: row.requests,
      tokens: row.tokens,
      cost: row.cost,
      updatedAt: row.updatedAt,
    }));
  }

  /** 写入账号天快照。 */
  async upsertAccountDailyStats(sourceId: string, rows: AiUsageAccountDailyStatInput[]): Promise<void> {
    if (rows.length === 0) return;
    const updatedAt = BigInt(Date.now());
    await this.commit(rows, (row) => this.db.aiUsageAccountDailyStat.upsert({
      where: { sourceId_accountId_day: { sourceId, accountId: row.accountId, day: row.day } },
      create: { ...row, sourceId, updatedAt },
      update: {
        requests: row.requests,
        tokens: row.tokens,
        cost: row.cost,
        actualCost: row.actualCost,
        userCost: row.userCost,
        updatedAt,
      },
    }));
  }

  /** 读取 day >= since 的账号天快照（升序）。 */
  async listAccountDailyStatsSince(sourceId: string, since: string): Promise<AiUsageAccountDailyStatRow[]> {
    const rows = await this.db.aiUsageAccountDailyStat.findMany({
      where: { sourceId, day: { gte: since } },
      orderBy: [{ day: 'asc' }, { accountId: 'asc' }],
    });
    return rows.map((row) => ({
      accountId: row.accountId,
      day: row.day,
      requests: row.requests,
      tokens: row.tokens,
      cost: row.cost,
      actualCost: row.actualCost,
      userCost: row.userCost,
      updatedAt: row.updatedAt,
    }));
  }

  /** 写入全平台模型天快照（(day, model) 唯一）。 */
  async upsertModelDailyStats(sourceId: string, rows: AiUsageModelDailyStatInput[]): Promise<void> {
    if (rows.length === 0) return;
    const updatedAt = BigInt(Date.now());
    await this.commit(rows, (row) => this.db.aiUsageModelDailyStat.upsert({
      where: { sourceId_day_model: { sourceId, day: row.day, model: row.model } },
      create: { ...row, sourceId, updatedAt },
      update: {
        requests: row.requests,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        cacheCreationTokens: row.cacheCreationTokens,
        cacheReadTokens: row.cacheReadTokens,
        totalTokens: row.totalTokens,
        cost: row.cost,
        actualCost: row.actualCost,
        updatedAt,
      },
    }));
  }

  /** 读取 day >= since 的模型天快照（升序）。 */
  async listModelDailyStatsSince(sourceId: string, since: string): Promise<AiUsageModelDailyStatRow[]> {
    const rows = await this.db.aiUsageModelDailyStat.findMany({
      where: { sourceId, day: { gte: since } },
      orderBy: [{ day: 'asc' }, { model: 'asc' }],
    });
    return rows.map((row) => ({
      day: row.day,
      model: row.model,
      requests: row.requests,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheCreationTokens: row.cacheCreationTokens,
      cacheReadTokens: row.cacheReadTokens,
      totalTokens: row.totalTokens,
      cost: row.cost,
      actualCost: row.actualCost,
      updatedAt: row.updatedAt,
    }));
  }
}
