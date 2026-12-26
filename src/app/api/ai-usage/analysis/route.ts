import { requireScope } from '@/app/server/auth/guard.server';
import { getAiUsageAnalysis } from '@/app/server/ai-usage-analysis.server';
import { getAiUsageConfig } from '@/app/server/ai-usage-config.server';
import { AiUsageQueryError, parseAiUsageAccountParam } from '@/app/server/ai-usage-query.server';
import { DEFAULT_AI_USAGE_PALETTE_ID } from '@/app/types/ai-usage.type';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

/**
 * AI 用量分析（3D/2D 用量图）授权只读接口。
 * 数据只包含已监控 Key 的趋势与全局汇总，不含管理凭据；
 * paletteId 是后台配置的全局配色，随响应下发（在 5 分钟数据缓存之外，改配置可较快生效）。
 */
export const GET = async (request: Request): Promise<Response> => {
  const guard = await requireScope(request.headers, 'aiUsage:read');
  if (!guard.ok) return guard.response;
  try {
    const [analysis, config] = await Promise.all([
      getAiUsageAnalysis({ accountId: parseAiUsageAccountParam(request.url) }),
      getAiUsageConfig(),
    ]);
    return SUCCESS({ ...analysis, paletteId: config.paletteId ?? DEFAULT_AI_USAGE_PALETTE_ID }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('获取 AI 用量分析数据失败:', error);
    return ERROR(
      { message: error instanceof Error ? error.message : '获取 AI 用量分析数据失败' },
      { status: error instanceof AiUsageQueryError ? error.status : 500, headers: CORS_HEADERS },
    );
  }
};

export function OPTIONS() {
  return handleCORS();
}