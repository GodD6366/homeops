import { z } from 'zod';

import type { ApiTokenRecord } from '@/app/server/repositories/api-token.repository';
import {
  HOMEOPS_MCP_TOKEN_NAME,
  isFullAccessScopes,
  MCP_DEFAULT_FULL_SCOPES,
  normalizeTokenScopes,
  TOKEN_SCOPES,
  type TokenScope,
} from '@/app/types/token-scopes.type';

/**
 * MCP Token 签发参数：
 * - 默认名称：`homeops-mcp`
 * - 默认权限：`['*']`（全权限），调用方可传入任意非空 TOKEN_SCOPES 子集来缩小权限
 * - 默认不自动撤销已有旧 Token，保证旧 Token 维持原权限且不被静默改动
 */
export const createMcpTokenSchema = z.object({
  name: z.string().trim().min(1, 'Token 名称不能为空').max(60, 'Token 名称不能超过 60 个字符').default(HOMEOPS_MCP_TOKEN_NAME),
  scopes: z.array(z.enum([...TOKEN_SCOPES])).min(1, '至少保留一个权限 scope').default([...MCP_DEFAULT_FULL_SCOPES]),
  /** 到期 Unix 秒；默认 null（长期有效），0 也视为永不过期。 */
  expiresAt: z.number().int().nonnegative().nullable().optional().default(null),
  /** 是否在签发时同时吊销同名的旧活跃 Token（默认 false，不触动已有 Token）。 */
  revokePrevious: z.boolean().optional().default(false),
});

export interface ParsedMcpTokenInput {
  name: string;
  scopes: TokenScope[];
  expiresAt: bigint | null;
  revokePrevious: boolean;
}

export type ParseMcpTokenResult =
  | { ok: true; data: ParsedMcpTokenInput }
  | { ok: false; message: string; details?: unknown };

/** 解析并归一化 MCP Token 签发请求体（空请求体按默认全权限处理）。 */
export function parseCreateMcpTokenPayload(rawBody: unknown): ParseMcpTokenResult {
  const input = rawBody === undefined || rawBody === null ? {} : rawBody;
  const parsed = createMcpTokenSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      message: '参数格式错误',
      details: parsed.error.flatten().fieldErrors,
    };
  }
  const scopes = normalizeTokenScopes(parsed.data.scopes);
  const expiresAt = parsed.data.expiresAt === null || parsed.data.expiresAt === 0
    ? null
    : BigInt(parsed.data.expiresAt * 1000);
  return {
    ok: true,
    data: {
      name: parsed.data.name,
      scopes,
      expiresAt,
      revokePrevious: parsed.data.revokePrevious,
    },
  };
}

export interface ApiTokenSummaryDto {
  id: number;
  name: string;
  prefix: string;
  scopes: string[];
  isFullAccess: boolean;
  expiresAt: number | null;
  lastUsedAt: number | null;
  createdAt: number;
}

/** 序列化 Token 记录给前端展示（绝不含 tokenHash 或明文）。 */
export function toApiTokenSummaryDto(record: ApiTokenRecord): ApiTokenSummaryDto {
  return {
    id: record.id,
    name: record.name,
    prefix: record.prefix,
    scopes: [...record.scopes],
    isFullAccess: isFullAccessScopes(record.scopes),
    expiresAt: record.expiresAt === null ? null : Number(record.expiresAt),
    lastUsedAt: record.lastUsedAt === null ? null : Number(record.lastUsedAt),
    createdAt: Number(record.createdAt),
  };
}
