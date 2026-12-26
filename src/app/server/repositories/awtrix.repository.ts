import type { DatabaseClient } from '@/app/server/repositories/types';

/** AWTRIX 领域：通知规则（awtrix_rules）与行情规则（awtrix_market_rules）。 */

export interface AwtrixRuleRow {
  id: number;
  name: string;
  enabled: boolean;
  triggerType: string;
  webhookToken: string | null;
  schedule: string | null;
  payload: string;
  lastRunAt: bigint | null;
  lastStatus: number | null;
  lastError: string | null;
  nextRunAt: bigint | null;
  createdAt: bigint;
  updatedAt: bigint;
}

export interface AwtrixMarketRuleRow {
  index: string;
  enabled: boolean;
  updatedAt: bigint;
}

export type AwtrixRulePatch = Partial<{
  name: string;
  enabled: boolean;
  triggerType: string;
  webhookToken: string | null;
  schedule: string | null;
  payload: string;
  nextRunAt: bigint | null;
}>;

function mapRuleRow(row: {
  id: number;
  name: string;
  enabled: boolean;
  triggerType: string;
  webhookToken: string | null;
  schedule: string | null;
  payload: string;
  lastRunAt: bigint | null;
  lastStatus: number | null;
  lastError: string | null;
  nextRunAt: bigint | null;
  createdAt: bigint;
  updatedAt: bigint;
}): AwtrixRuleRow {
  return { ...row };
}

function mapMarketRow(row: { index: string; enabled: boolean; updatedAt: bigint }): AwtrixMarketRuleRow {
  return { ...row };
}

export class AwtrixRepository {
  constructor(private readonly db: DatabaseClient) {}

  async listRules(): Promise<AwtrixRuleRow[]> {
    const rows = await this.db.awtrixRule.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map(mapRuleRow);
  }

  async findRuleById(id: number): Promise<AwtrixRuleRow | null> {
    const row = await this.db.awtrixRule.findUnique({ where: { id } });
    return row ? mapRuleRow(row) : null;
  }

  async findRuleByWebhookToken(token: string): Promise<AwtrixRuleRow | null> {
    const row = await this.db.awtrixRule.findFirst({
      where: { webhookToken: token, triggerType: 'webhook' },
    });
    return row ? mapRuleRow(row) : null;
  }

  /** 启用中的定时规则（scheduler 使用）。 */
  async listEnabledScheduledRules(): Promise<AwtrixRuleRow[]> {
    const rows = await this.db.awtrixRule.findMany({
      where: { enabled: true, triggerType: 'schedule' },
    });
    return rows.map(mapRuleRow);
  }

  async createRule(data: {
    name: string;
    enabled: boolean;
    triggerType: string;
    webhookToken?: string | null;
    schedule?: string | null;
    payload: string;
    nextRunAt?: bigint | null;
  }): Promise<AwtrixRuleRow> {
    const now = BigInt(Date.now());
    const row = await this.db.awtrixRule.create({
      data: {
        name: data.name,
        enabled: data.enabled,
        triggerType: data.triggerType,
        webhookToken: data.webhookToken ?? null,
        schedule: data.schedule ?? null,
        payload: data.payload,
        nextRunAt: data.nextRunAt ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
    return mapRuleRow(row);
  }

  async updateRule(
    id: number,
    patch: AwtrixRulePatch,
  ): Promise<AwtrixRuleRow | null> {
    const existing = await this.findRuleById(id);
    if (!existing) return null;
    const row = await this.db.awtrixRule.update({
      where: { id },
      data: { ...patch, updatedAt: BigInt(Date.now()) },
    });
    return mapRuleRow(row);
  }

  /** 定时规则执行结果回写（自动刷新 updatedAt）。 */
  async updateRuleRunResult(
    id: number,
    patch: { lastRunAt: bigint; lastStatus: number; lastError: string | null; nextRunAt: bigint },
  ): Promise<void> {
    await this.db.awtrixRule.update({
      where: { id },
      data: { ...patch, updatedAt: BigInt(Date.now()) },
    });
  }

  async updateRuleNextRunAt(id: number, nextRunAt: bigint): Promise<void> {
    await this.db.awtrixRule.update({ where: { id }, data: { nextRunAt } });
  }

  async deleteRule(id: number): Promise<boolean> {
    const result = await this.db.awtrixRule.deleteMany({ where: { id } });
    return result.count > 0;
  }

  /** 读取全部行情规则，缺失的定义自动补全为 enabled。 */
  async listMarketRules(indexes: string[]): Promise<AwtrixMarketRuleRow[]> {
    const now = BigInt(Date.now());
    const records = await Promise.all(
      indexes.map((index) =>
        this.db.awtrixMarketRule.upsert({
          where: { index },
          update: {},
          create: { index, enabled: true, updatedAt: now },
        }),
      ),
    );
    return records.map(mapMarketRow);
  }

  async upsertMarketRule(index: string, enabled: boolean): Promise<AwtrixMarketRuleRow> {
    const now = BigInt(Date.now());
    const row = await this.db.awtrixMarketRule.upsert({
      where: { index },
      update: { enabled, updatedAt: now },
      create: { index, enabled, updatedAt: now },
    });
    return mapMarketRow(row);
  }
}
