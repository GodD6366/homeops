import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { getRepositories } from '@/app/server/repositories';
import { PUBLIC_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

const RESPONSE_HEADERS = {
  ...PUBLIC_CORS_HEADERS,
  'Cache-Control': 'no-store',
};

/**
 * 公开健康检查：应用和数据库均可用时返回 200，适用于 UptimeRobot。
 */
export async function GET(): Promise<Response> {
  try {
    await getRepositories().appConfig.getJson('__health_check__');
    return apiSuccess(
      {
        status: 'ok',
        checks: { database: 'ok' },
        checkedAt: new Date().toISOString(),
      },
      { headers: RESPONSE_HEADERS },
    );
  } catch (error) {
    console.error('健康检查失败:', error);
    return apiError(503, '服务未就绪', null, { headers: RESPONSE_HEADERS });
  }
}

/** Uptime 服务可使用 HEAD，在执行同一健康检查后仅返回响应头。 */
export async function HEAD(): Promise<Response> {
  const response = await GET();
  return new Response(null, {
    status: response.status,
    headers: response.headers,
  });
}

export function OPTIONS(): Response {
  return handleCORS();
}
