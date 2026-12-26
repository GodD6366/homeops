import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { resolveScopedCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { getRepositories } from '@/app/server/repositories';
import { generateApiToken } from '@/app/server/repositories/api-token.repository';
import { createTokenSchema } from '@/app/server/schemas/v1';
import { findDisallowedScopes, isFullAccessScopes, normalizeTokenScopes } from '@/app/types/token-scopes.type';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/** GET /api/v1/admin/security/tokens —— 有效 Token 列表（不含哈希与明文）。 */
export async function GET(request: Request) {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'admin:tokens');
  if (!guard.ok) return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });
  const tokens = await getRepositories().apiToken.listActive();
  return apiSuccess(
    {
      tokens: tokens.map((token) => ({
        id: token.id,
        name: token.name,
        prefix: token.prefix,
        scopes: token.scopes,
        isFullAccess: isFullAccessScopes(token.scopes),
        expiresAt: token.expiresAt === null ? null : Number(token.expiresAt),
        lastUsedAt: token.lastUsedAt === null ? null : Number(token.lastUsedAt),
        createdAt: Number(token.createdAt),
      })),
      callerCanIssueFullAccess: guard.ctx.isOwner || guard.ctx.scopes.includes('*'),
      callerScopes: [...guard.ctx.scopes],
    },
    { headers: ADMIN_CORS_HEADERS },
  );
}

/** POST /api/v1/admin/security/tokens —— 创建 Token（明文仅返回一次，防止受限 Token 提权）。 */
export async function POST(request: Request) {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'admin:tokens');
  if (!guard.ok) return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });

  const parsed = createTokenSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return apiError(400, '参数格式错误', parsed.error.flatten().fieldErrors, { headers: ADMIN_CORS_HEADERS });
  }

  const scopes = normalizeTokenScopes(parsed.data.scopes);
  const disallowed = findDisallowedScopes(guard.ctx, scopes);
  if (disallowed.length > 0) {
    return apiError(
      403,
      `权限不足：不能签发超出当前凭据范围的权限（${disallowed.join(', ')}）`,
      { disallowedScopes: disallowed },
      { headers: ADMIN_CORS_HEADERS },
    );
  }

  const { token, prefix, tokenHash } = generateApiToken();
  const expiresAt = parsed.data.expiresAt === null || parsed.data.expiresAt === 0
    ? null
    : BigInt(parsed.data.expiresAt === undefined ? Date.now() + ONE_YEAR_MS : parsed.data.expiresAt * 1000);
  const record = await getRepositories().apiToken.create({
    name: parsed.data.name,
    prefix,
    tokenHash,
    scopes,
    expiresAt,
  });

  return apiSuccess(
    {
      id: record.id,
      token,
      prefix: record.prefix,
      name: record.name,
      scopes: record.scopes,
      isFullAccess: isFullAccessScopes(record.scopes),
      expiresAt: record.expiresAt === null ? null : Number(record.expiresAt),
      createdAt: Number(record.createdAt),
      // 重要：token 明文只在创建时返回一次，数据库只保存哈希
      note: '请立即保存 Token，明文仅此一次可见',
    },
    { headers: ADMIN_CORS_HEADERS },
  );
}

export function OPTIONS(): Response {
  return handleCORS();
}
