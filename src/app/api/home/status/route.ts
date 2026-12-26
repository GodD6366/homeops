import { headers } from 'next/headers';

import { handleCORS } from '@/app/api/cors-handler';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { probeHomeServices } from '@/app/server/home-services.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/** 首页服务探活：并发探测可探测的卡片，只回传可用性与延迟，不回传响应体。 */
export const GET = async () => {
  const context = await getSessionAuthContext(await headers());
  if (!context.authenticated) {
    return ERROR({ message: '未登录' }, { status: 401, headers: CORS_HEADERS });
  }

  try {
    return SUCCESS({ statuses: await probeHomeServices(), updatedAt: Date.now() }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('探测首页服务失败:', error);
    return ERROR({ message: '探测首页服务失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export function OPTIONS(): Response {
  return handleCORS();
}
