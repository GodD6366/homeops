import { handleCORS } from '@/app/api/cors-handler';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { FEATURE_KEYS, isFeatureAvailable } from '@/app/server/features/manifest';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * @swagger
 * /api/home/navigation:
 *   get:
 *     summary: 获取当前会话的导航可见范围，不返回系统配置
 *     tags: [Home]
 */
export async function GET(request: Request) {
  try {
    const { isOwner, authenticated } = await getSessionAuthContext(request.headers);
    if (!authenticated) return ERROR({ message: '请先登录' }, { status: 401, headers: HEADERS });
    const enabled = await Promise.all(FEATURE_KEYS.filter(isFeatureAvailable).map(async key => await isFeatureEnabled(key) ? key : null));
    return SUCCESS({ isOwner, modules: enabled.filter(Boolean) }, { headers: HEADERS });
  } catch (error) {
    console.error('获取导航失败', error);
    return ERROR({ message: '获取导航失败' }, { status: 500, headers: HEADERS });
  }
}

export function OPTIONS() {
  return handleCORS();
}
