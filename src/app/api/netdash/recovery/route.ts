import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  evaluateNetDashRecovery,
  getNetDashRecoveryStatus,
} from '@/app/server/netdash-recovery.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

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

export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    return SUCCESS(await getNetDashRecoveryStatus(), { headers: CORS_HEADERS });
  } catch (error) {
    console.error('读取 NetDash 自愈状态失败:', error);
    return ERROR({ message: '读取网络自愈状态失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const POST = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可执行此操作' }, { status: 403, headers: CORS_HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: CORS_HEADERS });
  }
  try {
    return SUCCESS(await evaluateNetDashRecovery(), { headers: CORS_HEADERS });
  } catch (error) {
    console.error('执行 NetDash 自愈检测失败:', error);
    return ERROR({ message: '网络自愈检测失败' }, { status: 502, headers: CORS_HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
