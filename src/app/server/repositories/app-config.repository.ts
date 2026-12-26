import type { Prisma } from '@/generated/sqlite';

import type { DatabaseClient, JsonValue } from '@/app/server/repositories/types';

/** 键值 JSON 配置表（app_configs），所有模块的持久化配置统一入口。 */
export class AppConfigRepository {
  constructor(private readonly db: DatabaseClient) {}

  async getJson(key: string): Promise<JsonValue | null> {
    const row = await this.db.appConfig.findUnique({ where: { key } });
    return (row?.value as JsonValue | undefined) ?? null;
  }

  async getVersionedJson(key: string) {
    return this.db.appConfig.findUnique({ where: { key }, select: { value: true, updatedAt: true } });
  }

  /** 仅替换仍是读取时版本的配置，避免把已删除的记录重新写入。 */
  async replaceJsonIfCurrent(key: string, version: bigint, value: JsonValue) {
    const now = BigInt(Date.now());
    const result = await this.db.appConfig.updateMany({
      where: { key, updatedAt: version },
      data: { value: value as Prisma.InputJsonValue, updatedAt: now > version ? now : version + BigInt(1) },
    });
    return result.count === 1;
  }

  /** 批量读取同一数据源的日期分片。 */
  async getJsonRange(prefix: string, start: string, end: string) {
    const rows = await this.db.appConfig.findMany({
      where: { key: { startsWith: prefix, gte: prefix + start, lte: prefix + end } },
      orderBy: { key: 'asc' }, select: { key: true, value: true },
    });
    return rows.map(row => ({ day: row.key.slice(prefix.length), value: row.value as JsonValue }));
  }

  /** 只用于新增快照，遇到任何已有键时整个批次回滚。 */
  async insertJsonBatch(entries: ReadonlyArray<{ key: string; value: JsonValue }>) {
    const updatedAt = BigInt(Date.now());
    await this.db.$transaction(entries.map(({ key, value }) => this.db.appConfig.create({
      data: { key, value: value as Prisma.InputJsonValue, updatedAt },
      select: { key: true },
    })));
  }

  async upsertJson(key: string, value: JsonValue, updatedAt = BigInt(Date.now())): Promise<void> {
    await this.db.appConfig.upsert({
      where: { key },
      create: { key, value: value as Prisma.InputJsonValue, updatedAt },
      update: { value: value as Prisma.InputJsonValue, updatedAt },
    });
  }

  async delete(key: string): Promise<void> {
    await this.db.appConfig.deleteMany({ where: { key } });
  }
}
