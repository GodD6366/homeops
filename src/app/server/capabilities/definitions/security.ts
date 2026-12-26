import { z } from 'zod';

import { CapabilityError } from '@/app/server/capabilities/registry';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import { getRepositories } from '@/app/server/repositories';
import { generateApiToken } from '@/app/server/repositories/api-token.repository';
import { createTokenSchema } from '@/app/server/schemas/v1';
import { findDisallowedScopes, normalizeTokenScopes } from '@/app/types/token-scopes.type';

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

const tokenIdSchema = z.number().int().positive();
const tokenRevokeSchema = z.object({
  id: tokenIdSchema,
  confirm: confirmField('吊销 Token 会立即终止其访问，必须显式确认，值为 CONFIRM'),
});
const revokeAllSchema = z.object({
  confirm: confirmField('吊销全部 Token 会立即终止所有机器访问，必须显式确认，值为 CONFIRM'),
});

export const securityCapabilities: CapabilityDefinition[] = [
  {
    domain: 'security',
    verb: 'tokens_list',
    title: '列出 API Token',
    description: '列出有效 API Token（不含哈希与明文）。',
    inputSchema: z.object({}),
    scope: 'admin:tokens',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => ({
      tokens: (await getRepositories().apiToken.listActive()).map((token) => ({
        id: token.id,
        name: token.name,
        prefix: token.prefix,
        scopes: token.scopes,
        expiresAt: token.expiresAt === null ? null : Number(token.expiresAt),
        lastUsedAt: token.lastUsedAt === null ? null : Number(token.lastUsedAt),
        createdAt: Number(token.createdAt),
      })),
    }),
  },
  {
    domain: 'security',
    verb: 'token_create',
    title: '创建 API Token',
    description: '创建带 scopes 的 Bearer Token；明文仅返回一次，数据库只存哈希。',
    inputSchema: createTokenSchema,
    scope: 'admin:tokens',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof createTokenSchema>;
      const scopes = normalizeTokenScopes(input.scopes);
      const disallowed = findDisallowedScopes(auth, scopes);
      if (disallowed.length > 0) {
        throw new CapabilityError(
          403,
          `权限不足：不能签发超出当前凭据范围的权限（${disallowed.join(', ')}）`,
          { disallowedScopes: disallowed },
        );
      }
      const { token, prefix, tokenHash } = generateApiToken();
      const expiresAt = input.expiresAt === null || input.expiresAt === 0
        ? null
        : BigInt(input.expiresAt === undefined ? Date.now() + ONE_YEAR_MS : input.expiresAt * 1000);
      const record = await getRepositories().apiToken.create({
        name: input.name,
        prefix,
        tokenHash,
        scopes,
        expiresAt,
      });
      return {
        token,
        prefix: record.prefix,
        name: record.name,
        scopes: record.scopes,
        expiresAt: record.expiresAt === null ? null : Number(record.expiresAt),
        createdAt: Number(record.createdAt),
        note: '请立即保存 Token，明文仅此一次可见',
      };
    },
  },
  {
    domain: 'security',
    verb: 'token_revoke',
    title: '吊销 API Token',
    description: '立即吊销单个 API Token。',
    inputSchema: tokenRevokeSchema,
    scope: 'admin:tokens',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    confirmLabel: '吊销后立即失效且不可恢复，必须显式确认',
    handler: async ({ params }) => {
      const { id } = params as z.infer<typeof tokenRevokeSchema>;
      const revoked = await getRepositories().apiToken.revoke(id);
      if (!revoked) throw new CapabilityError(404, 'Token 不存在或已吊销');
      return { revoked: true, id };
    },
  },
  {
    domain: 'security',
    verb: 'tokens_revoke_all',
    title: '吊销全部 API Token',
    description: '立即吊销全部 API Token（OWNER Session 不受影响）。',
    inputSchema: revokeAllSchema,
    scope: 'admin:tokens',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    confirmLabel: '吊销全部 Token 不可逆，必须显式确认',
    handler: async () => ({ revoked: await getRepositories().apiToken.revokeAll() }),
  },
];
