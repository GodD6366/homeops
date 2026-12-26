import type { McpHttpHandler } from '@modelcontextprotocol/server';

import { handleCORS } from '@/app/api/cors-handler';
import { apiError } from '@/app/server/api-response';
import { resolveScopedCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { createHomeWidgetsMcpHttpHandler } from '@/app/server/home-widgets/mcp.server';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const globalForHomeMcp = globalThis as typeof globalThis & { __homeopsHomeWidgetsMcpHandler?: McpHttpHandler };

function getHomeWidgetsMcpHandler(): McpHttpHandler {
  globalForHomeMcp.__homeopsHomeWidgetsMcpHandler ??= createHomeWidgetsMcpHttpHandler();
  return globalForHomeMcp.__homeopsHomeWidgetsMcpHandler;
}

/**
 * POST/GET/DELETE /api/v1/mcp/home —— 首页 Widget MCP（2026-07-28 + 旧版兼容）。
 * 显式携带 Bearer 时仅按该 Token 校验 home:widgets:read（不可借 OWNER Session 越权）；
 * 无 Bearer 时仅接受 OWNER Session，非 OWNER 普通 Session 拒绝。
 */
async function handleMcp(request: Request): Promise<Response> {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'home:widgets:read');
  if (!guard.ok) {
    return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });
  }

  try {
    const response = await getHomeWidgetsMcpHandler().fetch(request);
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch (error) {
    console.error('首页 Widget MCP 请求失败:', error);
    return Response.json({
      jsonrpc: '2.0',
      error: { code: -32603, message: 'MCP 请求处理失败' },
      id: null,
    }, { status: 500, headers: ADMIN_CORS_HEADERS });
  }
}

export const POST = handleMcp;
export const GET = handleMcp;
export const DELETE = handleMcp;

export function OPTIONS(): Response {
  return handleCORS();
}
