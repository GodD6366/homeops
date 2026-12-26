import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { recordLanSpeedtest } from '@/app/server/netdash-speedtest.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * 持久化浏览器端完成的内网测速记录
 * @swagger
 * /api/netdash/speedtest/lan/record:
 *   post:
 *     summary: 保存内网测速结果到持久化历史
 *     tags: [NetDash]
 */
export async function POST(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可保存内网测速记录' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: HEADERS });
  }

  try {
    const body: unknown = await request.json();
    const record = await recordLanSpeedtest(body);
    return SUCCESS({ record }, { headers: HEADERS });
  } catch (error) {
    console.error('保存内网测速记录失败:', error);
    return ERROR({ message: '内网测速数据无效' }, { status: 400, headers: HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
