import { requireScope } from '@/app/server/auth/guard.server';

import { getAiUsageDashboard } from '@/app/server/ai-usage.server';
import { AiUsageQueryError, parseAiUsageAccountParam } from '@/app/server/ai-usage-query.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

/**
 * AI 用量监控（sub2api）授权只读接口
 */
export const GET = async (request: Request): Promise<Response> => {
  const guard = await requireScope(request.headers, 'aiUsage:read');
  if (!guard.ok) return guard.response;
  try {
    const dashboard = await getAiUsageDashboard({ accountId: parseAiUsageAccountParam(request.url) });
    return SUCCESS({
      accounts: dashboard.accounts,
      keys: dashboard.keys,
      ops: dashboard.ops,
      rankings: dashboard.rankings,
      openaiStatus: dashboard.openaiStatus,
      keyDiscovery: dashboard.keyDiscovery,
      updatedAt: dashboard.updatedAt,
    }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('获取 AI 用量监控数据失败:', error);
    return ERROR(
      { message: error instanceof Error ? error.message : '获取 AI 用量监控数据失败' },
      { status: error instanceof AiUsageQueryError ? error.status : 500, headers: CORS_HEADERS },
    );
  }
};

export function OPTIONS() {
  return handleCORS();
}
