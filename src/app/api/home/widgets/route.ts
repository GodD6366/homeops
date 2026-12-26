import { headers } from 'next/headers';

import { handleCORS } from '@/app/api/cors-handler';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { getHomeWidgets } from '@/app/server/home-widgets.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/** 家庭服务首页 Widget 聚合接口：只返回脱敏后的统计信息。 */
export const GET = async () => {
  const context = await getSessionAuthContext(await headers());
  if (!context.authenticated) {
    return ERROR({ message: '未登录' }, { status: 401, headers: CORS_HEADERS });
  }

  try {
    const widgets = await getHomeWidgets();
    return SUCCESS({ widgets, updatedAt: Date.now() }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('获取首页 Widget 失败:', error);
    return ERROR({ message: '获取首页 Widget 失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export function OPTIONS(): Response {
  return handleCORS();
}
