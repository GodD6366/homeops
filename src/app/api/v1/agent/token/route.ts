import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { resolveScopedCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { HOMEOPS_AGENT_TOKEN_NAME } from '@/app/server/homeops-installer/skill-catalog';
import { parseCreateMcpTokenPayload, toApiTokenSummaryDto } from '@/app/server/mcp-token.server';
import { getRepositories } from '@/app/server/repositories';
import { generateApiToken } from '@/app/server/repositories/api-token.repository';
import {
  findDisallowedScopes,
  HOMEOPS_MCP_TOKEN_NAME,
  isFullAccessScopes,
} from '@/app/types/token-scopes.type';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

async function readOptionalJsonBody(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await request.text().catch(() => '');
  if (!text.trim()) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

async function revokeTokensByNames(names: ReadonlySet<string>): Promise<number> {
  const repositories = getRepositories();
  let revoked = 0;
  for (const record of await repositories.apiToken.listActive()) {
    if (!names.has(record.name)) continue;
    if (await repositories.apiToken.revoke(record.id)) revoked += 1;
  }
  return revoked;
}

/**
 * GET /api/v1/agent/token —— 查看活跃 Token 状态（供 MCP 接入页展示；不含哈希与明文）。
 * 匿名返回 401，无 admin:tokens 返回 403。
 */
export async function GET(request: Request) {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'admin:tokens');
  if (!guard.ok) return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });

  const active = await getRepositories().apiToken.listActive();
  return apiSuccess(
    {
      tokens: active.map(toApiTokenSummaryDto),
      callerCanIssueFullAccess: guard.ctx.isOwner || guard.ctx.scopes.includes('*'),
      callerScopes: [...guard.ctx.scopes],
    },
    { headers: ADMIN_CORS_HEADERS },
  );
}

/**
 * POST /api/v1/agent/token —— MCP 接入页签发 MCP Token。
 * - 匿名返回 401；需 OWNER 或具备 admin:tokens scope。
 * - 默认名称 `homeops-mcp`，默认全权限 `['*']`，调用方可传入 scopes 缩小权限。
 * - 防提权：受限旧 Token 不可签发超出自身 scopes 的权限（含 `*`）；不修改、不提权任何已有旧 Token。
 */
export async function POST(request: Request) {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'admin:tokens');
  if (!guard.ok) return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });

  const body = await readOptionalJsonBody(request);
  if (!body.ok) {
    return apiError(400, '请求体不是合法 JSON', null, { headers: ADMIN_CORS_HEADERS });
  }
  const parsed = parseCreateMcpTokenPayload(body.value);
  if (!parsed.ok) {
    return apiError(400, parsed.message, parsed.details ?? null, { headers: ADMIN_CORS_HEADERS });
  }

  const disallowed = findDisallowedScopes(guard.ctx, parsed.data.scopes);
  if (disallowed.length > 0) {
    return apiError(
      403,
      `权限不足：不能签发超出当前凭据范围的权限（${disallowed.join(', ')}）`,
      { disallowedScopes: disallowed },
      { headers: ADMIN_CORS_HEADERS },
    );
  }

  if (parsed.data.revokePrevious) {
    await revokeTokensByNames(new Set([parsed.data.name]));
  }

  const { token, prefix, tokenHash } = generateApiToken();
  const record = await getRepositories().apiToken.create({
    name: parsed.data.name,
    prefix,
    tokenHash,
    scopes: parsed.data.scopes,
    expiresAt: parsed.data.expiresAt,
  });

  return apiSuccess(
    {
      id: record.id,
      token,
      prefix: record.prefix,
      name: record.name,
      scopes: record.scopes,
      isFullAccess: isFullAccessScopes(record.scopes),
      createdAt: Number(record.createdAt),
      expiresAt: record.expiresAt === null ? null : Number(record.expiresAt),
      note: '请立即保存，明文仅此一次可见',
    },
    { headers: ADMIN_CORS_HEADERS },
  );
}

/**
 * DELETE /api/v1/agent/token —— 撤销 MCP/Agent Token。
 * - 传入 `?id=<id>` 或 body `{ id }` 时精准吊销单个 Token。
 * - 未传 id 时兼容旧行为，吊销默认命名的 MCP/Agent Token。
 */
export async function DELETE(request: Request) {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'admin:tokens');
  if (!guard.ok) return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });

  const { searchParams } = new URL(request.url);
  const queryId = searchParams.get('id');
  const body = queryId === null ? await readOptionalJsonBody(request) : { ok: true as const, value: undefined };
  if (!body.ok) {
    return apiError(400, '请求体不是合法 JSON', null, { headers: ADMIN_CORS_HEADERS });
  }

  const bodyId = body.value && typeof body.value === 'object' && 'id' in body.value
    ? (body.value as { id?: unknown }).id
    : undefined;
  const rawId = queryId ?? bodyId;

  if (rawId !== undefined && rawId !== null && rawId !== '') {
    const tokenId = Number(rawId);
    if (!Number.isInteger(tokenId) || tokenId <= 0) {
      return apiError(400, 'Token ID 无效', null, { headers: ADMIN_CORS_HEADERS });
    }
    const revoked = await getRepositories().apiToken.revoke(tokenId);
    if (!revoked) {
      return apiError(404, 'Token 不存在或已吊销', null, { headers: ADMIN_CORS_HEADERS });
    }
    return apiSuccess({ revoked: 1, id: tokenId }, { headers: ADMIN_CORS_HEADERS });
  }

  const revoked = await revokeTokensByNames(new Set([HOMEOPS_MCP_TOKEN_NAME, HOMEOPS_AGENT_TOKEN_NAME]));
  return apiSuccess({ revoked }, { headers: ADMIN_CORS_HEADERS });
}

export function OPTIONS(): Response {
  return handleCORS();
}
