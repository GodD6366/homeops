import { createHash, randomBytes } from 'node:crypto';

import type { Prisma } from '@/generated/sqlite';

import type { DatabaseClient } from '@/app/server/repositories/types';

/**
 * API Token（Bearer）：只存哈希与前缀，支持 scopes、有效期与吊销。
 * - token 格式：`mst_<随机串>`；`prefix` 为公开前缀（列表展示用）。
 * - 数据库只保存 `tokenHash`（SHA-256）与 `prefix`，不保存明文。
 */

const TOKEN_PREFIX = 'mst_';
const TOKEN_RANDOM_BYTES = 24; // 192-bit 随机串

export interface ApiTokenRecord {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  expiresAt: bigint | null;
  lastUsedAt: bigint | null;
  revokedAt: bigint | null;
  createdAt: bigint;
  updatedAt: bigint;
}

function mapRow(row: {
  id: number;
  name: string;
  prefix: string;
  scopes: Prisma.JsonValue;
  expiresAt: bigint | null;
  lastUsedAt: bigint | null;
  revokedAt: bigint | null;
  createdAt: bigint;
  updatedAt: bigint;
}): ApiTokenRecord {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: Array.isArray(row.scopes) ? row.scopes.filter((s): s is string => typeof s === 'string') : [],
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function generateApiToken(): { token: string; prefix: string; tokenHash: string } {
  const secret = randomBytes(TOKEN_RANDOM_BYTES).toString('base64url');
  const token = `${TOKEN_PREFIX}${secret}`;
  return {
    token,
    prefix: token.slice(0, 12), // mst_ + 前 8 位
    tokenHash: sha256(token),
  };
}

export class ApiTokenRepository {
  constructor(private readonly db: DatabaseClient) {}

  async create(params: {
    name: string;
    prefix: string;
    tokenHash: string;
    scopes: string[];
    expiresAt?: bigint | null;
  }): Promise<ApiTokenRecord> {
    const now = BigInt(Date.now());
    const row = await this.db.apiToken.create({
      data: {
        name: params.name,
        prefix: params.prefix,
        tokenHash: params.tokenHash,
        scopes: params.scopes as unknown as Prisma.InputJsonValue,
        expiresAt: params.expiresAt ?? null,
        createdAt: now,
        updatedAt: now,
      },
    });
    return mapRow(row);
  }

  /** 按前缀查找（前缀唯一）。 */
  async findByPrefix(prefix: string): Promise<ApiTokenRecord | null> {
    const row = await this.db.apiToken.findUnique({ where: { prefix } });
    return row ? mapRow(row) : null;
  }

  /**
   * 校验完整 token：前缀查找 + SHA-256 哈希比对 + 吊销/过期检查。
   * 数据库只保存哈希，本方法是唯一的哈希比对入口；返回的记录不含 tokenHash。
   */
  async verifyByToken(token: string): Promise<ApiTokenRecord | null> {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const prefix = token.slice(0, 12);
    const row = await this.db.apiToken.findUnique({ where: { prefix } });
    if (!row || row.revokedAt !== null) return null;
    if (row.expiresAt !== null && row.expiresAt < BigInt(Date.now())) return null;
    if (sha256(token) !== row.tokenHash) return null;
    return mapRow(row);
  }

  async listActive(): Promise<ApiTokenRecord[]> {
    const rows = await this.db.apiToken.findMany({
      where: { revokedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(mapRow);
  }

  async markUsed(id: number, usedAt = BigInt(Date.now())): Promise<void> {
    await this.db.apiToken.update({ where: { id }, data: { lastUsedAt: usedAt, updatedAt: usedAt } });
  }

  async revoke(id: number, revokedAt = BigInt(Date.now())): Promise<boolean> {
    const result = await this.db.apiToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt, updatedAt: revokedAt },
    });
    return result.count > 0;
  }

  async revokeAll(): Promise<number> {
    const result = await this.db.apiToken.updateMany({
      where: { revokedAt: null },
      data: { revokedAt: BigInt(Date.now()) },
    });
    return result.count;
  }
}
