import { isFeatureEnabled } from '@/app/server/features/features.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { consumeRateLimit, resolveClientIp } from '@/app/server/rate-limit.server';
import { publicOpenApi } from '@/app/server/openapi/public';
import { PUBLIC_CORS_HEADERS } from '@/app/utils';

export async function GET(request: Request) {
  const rate = consumeRateLimit(resolveClientIp(request));
  if (!rate.allowed) {
    return apiError(429, '请求过于频繁，请稍后再试', null, {
      headers: { ...PUBLIC_CORS_HEADERS, 'Retry-After': String(rate.retryAfterSec) },
    });
  }
  if (!(await isFeatureEnabled('apiDocs'))) {
    return apiError(404, '接口文档已停用', null, { headers: PUBLIC_CORS_HEADERS });
  }
  return apiSuccess(publicOpenApi, { headers: PUBLIC_CORS_HEADERS });
}
