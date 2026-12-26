import { createHash, randomBytes } from 'node:crypto';

import type { DatabaseClient } from '@/app/server/repositories/types';

/**
 * Webhook 客户端凭据（独立多客户端 Bearer）：只存哈希与前缀。
 * 与 API Token 分离：Webhook 调用方（CI、Bark 等）各自持有一枚凭据。
 */

const PREFIX = 'whk_';
const RANDOM_BYTES = 24;

export interface WebhookClientRecord {
  id: number;
  name: string;
  prefix: string;
  enabled: boolean;
  createdAt: bigint;
  updatedAt: bigint;
}

function mapRow(row: {
  id: number;
  name: string;
  prefix: string;
  enabled: boolean;
  createdAt: bigint;
  updatedAt: bigint;
}): WebhookClientRecord {
  return { ...row };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function generateWebhookClientToken(): { token: string; prefix: string; tokenHash: string } {
  const secret = randomBytes(RANDOM_BYTES).toString('base64url');
  const token = `${PREFIX}${secret}`;
  return { token, prefix: token.slice(0, 12), tokenHash: sha256(token) };
}

export class WebhookClientRepository {
  constructor(private readonly db: DatabaseClient) {}

  async create(params: { name: string; prefix: string; tokenHash: string }): Promise<WebhookClientRecord> {
    const now = BigInt(Date.now());
    const row = await this.db.webhookClient.create({
      data: { name: params.name, prefix: params.prefix, tokenHash: params.tokenHash, createdAt: now, updatedAt: now },
    });
    return mapRow(row);
  }

  async list(): Promise<WebhookClientRecord[]> {
    const rows = await this.db.webhookClient.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map(mapRow);
  }

  /** 校验完整 token（前缀 + SHA-256 + enabled）。 */
  async verifyByToken(token: string): Promise<WebhookClientRecord | null> {
    if (!token.startsWith(PREFIX)) return null;
    const row = await this.db.webhookClient.findUnique({ where: { prefix: token.slice(0, 12) } });
    if (!row || !row.enabled) return null;
    if (sha256(token) !== row.tokenHash) return null;
    return mapRow(row);
  }

  async setEnabled(id: number, enabled: boolean): Promise<boolean> {
    const result = await this.db.webhookClient.updateMany({
      where: { id },
      data: { enabled, updatedAt: BigInt(Date.now()) },
    });
    return result.count > 0;
  }

  async delete(id: number): Promise<boolean> {
    const result = await this.db.webhookClient.deleteMany({ where: { id } });
    return result.count > 0;
  }
}
