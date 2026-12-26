import { decryptSecret, encryptSecret } from '@/app/server/security/config-encryption.server';
import type { DatabaseClient } from '@/app/server/repositories/types';

/** AI 基础配置（ai_config 单行表）。业务时间由应用写入毫秒 BigInt。 */

export interface AIConfigRow {
  id: number;
  apiKey: string;
  baseUrl: string;
  fastModel: string;
  textModel: string;
  vlmModel: string;
  embeddingModel: string;
  updatedAt: bigint;
}

export type AIConfigPatch = Partial<Omit<AIConfigRow, 'id' | 'updatedAt'>>;

function mapRow(row: {
  id: number;
  apiKey: string;
  baseUrl: string;
  fastModel: string;
  textModel: string;
  vlmModel: string;
  embeddingModel: string;
  updatedAt: bigint;
}): AIConfigRow {
  return { ...row, apiKey: decryptSecret(row.apiKey) };
}

export class AIConfigRepository {
  constructor(private readonly db: DatabaseClient) {}

  async findFirst(): Promise<AIConfigRow | null> {
    const row = await this.db.aIConfig.findFirst();
    return row ? mapRow(row) : null;
  }

  /** 获取单行，不存在时创建（带应用写入的 updatedAt）。 */
  async ensureRow(): Promise<AIConfigRow> {
    const existing = await this.findFirst();
    if (existing) return existing;
    const created = await this.db.aIConfig.create({
      data: { updatedAt: BigInt(Date.now()) },
    });
    return mapRow(created);
  }

  /** 更新单行；无行时自动创建（首写即建），自动刷新 updatedAt。 */
  async updateFirst(patch: AIConfigPatch): Promise<AIConfigRow | null> {
    if (patch.apiKey) patch = { ...patch, apiKey: encryptSecret(patch.apiKey) };
    const existing = await this.ensureRow();
    const updated = await this.db.aIConfig.update({
      where: { id: existing.id },
      data: { ...patch, updatedAt: BigInt(Date.now()) },
    });
    return mapRow(updated);
  }
}
