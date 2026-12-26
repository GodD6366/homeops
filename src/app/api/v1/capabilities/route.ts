import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { describeCapability, getCapabilityRegistry } from '@/app/server/capabilities';
import { resolveCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/capabilities —— 当前认证身份可见的能力清单（scope + 功能开关已过滤）。
 * 供 homeops CLI 与任何 HTTP 客户端发现能力，不包含 handler 实现。
 * 显式携带 Bearer 时优先且仅按该 Token 鉴权（不可借 OWNER Session 越权）；非 OWNER 普通 Session 拒绝。
 */
export async function GET(request: Request) {
  const auth = await resolveCapabilityAuth(request.headers);
  if (!auth.ok) {
    return apiError(auth.status, auth.message, null, { headers: ADMIN_CORS_HEADERS });
  }
  const available = await getCapabilityRegistry().listAvailable(auth.ctx);
  return apiSuccess(
    {
      server: 'homeops',
      principal: {
        type: auth.ctx.principal,
        username: auth.ctx.username,
        tokenName: auth.ctx.tokenName,
        isOwner: auth.ctx.isOwner,
        scopes: auth.ctx.scopes,
      },
      tools: available.map(describeCapability),
    },
    { headers: ADMIN_CORS_HEADERS },
  );
}

export function OPTIONS(): Response {
  return handleCORS();
}
