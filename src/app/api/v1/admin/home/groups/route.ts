import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { requireScope } from '@/app/server/auth/guard.server';
import {
  getHomeServiceGroups,
  saveHomeServiceGroups,
} from '@/app/server/home-services.server';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/home/groups —— 首页分组清单（按展示顺序）。 */
export async function GET(request: Request): Promise<Response> {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    return apiSuccess({ groups: await getHomeServiceGroups() }, { headers: ADMIN_CORS_HEADERS });
  } catch (error) {
    console.error('读取首页分组失败:', error);
    return apiError(500, '读取首页分组失败', null, { headers: ADMIN_CORS_HEADERS });
  }
}

/** PUT /api/v1/admin/home/groups —— 覆盖保存分组清单（增删改与排序都走这里）。 */
export async function PUT(request: Request): Promise<Response> {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    const body = await request.json() as { groups?: unknown };
    return apiSuccess({ groups: await saveHomeServiceGroups(body.groups) }, { headers: ADMIN_CORS_HEADERS });
  } catch (error) {
    console.error('保存首页分组失败:', error);
    return apiError(400, error instanceof Error ? error.message : '保存首页分组失败', null, { headers: ADMIN_CORS_HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
