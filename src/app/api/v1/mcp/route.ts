import { handleCORS } from '@/app/api/cors-handler';
import { apiError } from '@/app/server/api-response';
import { getCapabilityRegistry } from '@/app/server/capabilities';
import { resolveCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { createUnifiedMcpHttpHandler, type UnifiedMcpHttpHandler } from '@/app/server/capabilities/mcp.server';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const globalForMcp = globalThis as typeof globalThis & { __homeopsUnifiedMcpHandler?: UnifiedMcpHttpHandler };

function getUnifiedMcpHandler(): UnifiedMcpHttpHandler {
  globalForMcp.__homeopsUnifiedMcpHandler ??= createUnifiedMcpHttpHandler(getCapabilityRegistry());
  return globalForMcp.__homeopsUnifiedMcpHandler;
}

/**
 * POST/GET/DELETE /api/v1/mcp —— 统一 HOMEOPS MCP（官方 2026-07-28 + 2025/2024 旧版无状态兼容）。
 * - 认证：显式携带 Bearer 时仅按该 Token 权限鉴权（即使同时带 OWNER Session 也不可越权）；
 *   无 Bearer 时仅接受 OWNER Session，非 OWNER 普通 Session 返回 403，匿名返回 401。
 * - 工具按认证身份的 scopes 与功能开关过滤；危险操作由 confirm 字段服务端校验。
 * - 由 SDK v2 `createMcpHandler` 每请求构建独立 Server 实例，避免跨请求共享状态。
 */
async function handleMcp(request: Request): Promise<Response> {
  try {
    const auth = await resolveCapabilityAuth(request.headers);
    if (!auth.ok) {
      return apiError(auth.status, auth.message, null, { headers: ADMIN_CORS_HEADERS });
    }
    return await getUnifiedMcpHandler().handleRequest(request, auth.ctx);
  } catch (error) {
    console.error('统一 MCP 请求失败:', error);
    return apiError(500, 'MCP 请求处理失败', null, { headers: ADMIN_CORS_HEADERS });
  }
}

export const POST = handleMcp;
export const GET = handleMcp;
export const DELETE = handleMcp;

export function OPTIONS(): Response {
  return handleCORS();
}
