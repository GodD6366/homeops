import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { CORS_HEADERS } from '@/app/utils';

import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HEADERS = {
  ...CORS_HEADERS,
  'Cache-Control': 'no-store, no-transform',
};

/**
 * 内网测速空载延迟探针
 * @swagger
 * /api/netdash/speedtest/lan/ping:
 *   get:
 *     summary: 内网测速空载延迟探针（返回 204）
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const start = performance.now();
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  // 逐次鉴权。浏览器按本次实际耗时校正 HTTP 往返时间。
  const headers = new Headers(HEADERS);
  headers.set('Server-Timing', `netdash;dur=${(performance.now() - start).toFixed(2)}`);
  // 转发头仅用于界面提示。Next 也可能为直连请求填充单个 X-Forwarded-For。
  if (request.headers.has('forwarded') || request.headers.has('via')
    || request.headers.get('x-forwarded-for')?.includes(',')
    || request.headers.has('x-real-ip')) {
    headers.set('X-Netdash-Forwarded', '1');
  }
  return new Response(null, { status: 204, headers });
}

export async function HEAD(request: NextRequest): Promise<Response> {
  return GET(request);
}

export function OPTIONS(): Response {
  return handleCORS();
}
