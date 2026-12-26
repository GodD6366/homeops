import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { requireScope } from '@/app/server/auth/guard.server';
import {
  getHomeServiceGroups,
  getHomeServices,
  HOME_WIDGET_OPTIONS,
  isBuiltInHomeService,
  saveHomeServices,
} from '@/app/server/home-services.server';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

async function responseData(cards: Awaited<ReturnType<typeof getHomeServices>>) {
  return {
    cards: cards.map((card) => ({ ...card, builtIn: isBuiltInHomeService(card.id) })),
    groups: await getHomeServiceGroups(),
    widgets: HOME_WIDGET_OPTIONS,
  };
}

/** GET /api/v1/admin/home/services —— 首页卡片配置。 */
export async function GET(request: Request): Promise<Response> {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    return apiSuccess(await responseData(await getHomeServices()), { headers: ADMIN_CORS_HEADERS });
  } catch (error) {
    console.error('读取首页卡片配置失败:', error);
    return apiError(500, '读取首页卡片配置失败', null, { headers: ADMIN_CORS_HEADERS });
  }
}

/** PUT /api/v1/admin/home/services —— 覆盖保存完整首页卡片清单。 */
export async function PUT(request: Request): Promise<Response> {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    const body = await request.json() as { cards?: unknown };
    return apiSuccess(await responseData(await saveHomeServices(body.cards)), { headers: ADMIN_CORS_HEADERS });
  } catch (error) {
    console.error('保存首页卡片配置失败:', error);
    return apiError(400, error instanceof Error ? error.message : '保存首页卡片配置失败', null, { headers: ADMIN_CORS_HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
