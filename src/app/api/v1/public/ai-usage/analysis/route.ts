import { apiError, apiSuccess } from '@/app/server/api-response';
import { consumeRateLimit, resolveClientIp } from '@/app/server/rate-limit.server';
import { isFeatureAnonymousRead, isFeatureEnabled } from '@/app/server/features/features.server';
import { getAiUsageAnalysis } from '@/app/server/ai-usage-analysis.server';
import { AiUsageQueryError, parseAiUsageAccountParam } from '@/app/server/ai-usage-query.server';
import { PUBLIC_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/public/ai-usage/analysis
 * 匿名只读（模块启用且 anonymousRead 开启时）：3D/2D 用量分析数据。
 * 只包含已监控 Key 的趋势点与全局汇总，无管理凭据。
 */
export async function GET(request: Request) {
  if (!(await isFeatureEnabled('aiUsage')) || !(await isFeatureAnonymousRead('aiUsage'))) {
    return apiError(404, 'Not Found', null, { headers: PUBLIC_CORS_HEADERS });
  }

  const ip = resolveClientIp(request);
  const rate = consumeRateLimit(ip);
  if (!rate.allowed) {
    return apiError(429, '请求过于频繁，请稍后再试', null, {
      headers: { ...PUBLIC_CORS_HEADERS, 'Retry-After': String(rate.retryAfterSec) },
    });
  }

  try {
    const data = await getAiUsageAnalysis({ accountId: parseAiUsageAccountParam(request.url) });
    return apiSuccess(data, { headers: PUBLIC_CORS_HEADERS });
  } catch (error) {
    console.error('公开 AI 用量分析读取失败:', error);
    if (error instanceof AiUsageQueryError) {
      return apiError(error.status, error.message, null, { headers: PUBLIC_CORS_HEADERS });
    }
    return apiError(500, '读取 AI 用量分析数据失败', null, { headers: PUBLIC_CORS_HEADERS });
  }
}