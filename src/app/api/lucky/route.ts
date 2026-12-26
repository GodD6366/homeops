import { requireScope } from '@/app/server/auth/guard.server';

import { handleCORS } from '@/app/api/cors-handler';
import { LuckyClient } from '@/app/server/lucky.server';
import { CORS_HEADERS, ERROR, timeout } from '@/app/utils';

type LuckyData = Record<string, unknown>;

let cachedLuckyData: LuckyData | null = null;

export const GET = async (request: Request) => {
  const guard = await requireScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  const baseUrl = process.env.LUCKY_URL?.trim();
  const openToken = process.env.LUCKY_OPEN_TOKEN?.trim();
  if (!baseUrl || !openToken) {
    return ERROR({ message: 'Lucky API 未配置' }, { status: 503, headers: CORS_HEADERS });
  }

  const luckyClient = LuckyClient.init({ enabled: true, baseUrl, openToken });

  try {
    const luckyData = await Promise.race([
      luckyClient.getLuckyStatusInfo(),
      timeout(2000),
    ]) as LuckyData;
    cachedLuckyData = luckyData;
    return Response.json({ ...luckyData, from: 'api' }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('获取 Lucky 状态失败:', error instanceof Error ? error.message : String(error));
    if (cachedLuckyData) {
      return Response.json({ ...cachedLuckyData, from: 'cache' }, { headers: CORS_HEADERS });
    }
    return ERROR(
      { message: error instanceof Error ? error.message : '请求失败，且无可用缓存数据' },
      { status: 502, headers: CORS_HEADERS },
    );
  }
};

export function OPTIONS(): Response {
  return handleCORS();
}
