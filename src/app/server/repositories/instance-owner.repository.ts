import type { DatabaseClient } from '@/app/server/repositories/types';

/**
 * OWNER 单例（固定主键 id=1）。
 * 不依赖数据库特有的部分唯一索引：任何时刻最多一条 OWNER 记录。
 */

export interface InstanceOwnerRecord {
  id: number;
  username: string;
  passwordHash: string;
  createdAt: bigint;
  updatedAt: bigint;
}

export const INSTANCE_OWNER_ID = 1;

function mapRow(row: {
  id: number;
  username: string;
  passwordHash: string;
  createdAt: bigint;
  updatedAt: bigint;
}): InstanceOwnerRecord {
  return {
    id: row.id,
    username: row.username,
    passwordHash: row.passwordHash,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class InstanceOwnerRepository {
  constructor(private readonly db: DatabaseClient) {}

  async getOwner(): Promise<InstanceOwnerRecord | null> {
    const row = await this.db.instanceOwner.findUnique({ where: { id: INSTANCE_OWNER_ID } });
    return row ? mapRow(row) : null;
  }

  async countOwners(): Promise<number> {
    return this.db.instanceOwner.count();
  }

  /** 创建 OWNER；固定主键保证并发抢注只有一个成功，其余抛出唯一键/主键冲突。 */
  async createOwner(params: {
    username: string;
    passwordHash: string;
    createdAt?: bigint;
    updatedAt?: bigint;
  }): Promise<InstanceOwnerRecord> {
    const now = BigInt(Date.now());
    const row = await this.db.instanceOwner.create({
      data: {
        id: INSTANCE_OWNER_ID,
        username: params.username,
        passwordHash: params.passwordHash,
        createdAt: params.createdAt ?? now,
        updatedAt: params.updatedAt ?? now,
      },
    });
    return mapRow(row);
  }

  async updateOwnerPassword(passwordHash: string, updatedAt = BigInt(Date.now())): Promise<void> {
    await this.db.instanceOwner.update({
      where: { id: INSTANCE_OWNER_ID },
      data: { passwordHash, updatedAt },
    });
  }

  async updateOwnerUsername(username: string, updatedAt = BigInt(Date.now())): Promise<void> {
    await this.db.instanceOwner.update({
      where: { id: INSTANCE_OWNER_ID },
      data: { username, updatedAt },
    });
  }
}
