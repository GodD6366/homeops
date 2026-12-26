import type { DatabaseClient } from '@/app/server/repositories/types';

/** 恢复码：一次生成、只存哈希，可重置密码。 */

export interface RecoveryCodeRecord {
  id: number;
  codeHash: string;
  createdAt: bigint;
  usedAt: bigint | null;
}

function mapRow(row: {
  id: number;
  codeHash: string;
  createdAt: bigint;
  usedAt: bigint | null;
}): RecoveryCodeRecord {
  return { ...row };
}

export class RecoveryCodeRepository {
  constructor(private readonly db: DatabaseClient) {}

  async create(codeHash: string): Promise<RecoveryCodeRecord> {
    const row = await this.db.recoveryCode.create({
      data: { codeHash, createdAt: BigInt(Date.now()) },
    });
    return mapRow(row);
  }

  /** 查找未使用的恢复码（散列比对由调用方完成）。 */
  async findActiveByHash(codeHash: string): Promise<RecoveryCodeRecord | null> {
    const row = await this.db.recoveryCode.findFirst({
      where: { codeHash, usedAt: null },
    });
    return row ? mapRow(row) : null;
  }

  async markUsed(id: number, usedAt = BigInt(Date.now())): Promise<void> {
    await this.db.recoveryCode.update({ where: { id }, data: { usedAt } });
  }
}
