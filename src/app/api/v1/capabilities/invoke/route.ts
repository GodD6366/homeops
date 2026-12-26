import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { CapabilityError, getCapabilityRegistry } from '@/app/server/capabilities';
import { resolveCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

const invokeBodySchema = z.object({
  domain: z.string().trim().min(1).max(64),
  verb: z.string().trim().min(1).max(64),
  params: z.record(z.string(), z.unknown()).default({}),
});

/**
 * POST /api/v1/capabilities/invoke —— 统一能力分派（homeops CLI 的 HTTP 底座）。
 * body: { domain, verb, params }；服务端执行 scope/feature/Zod/confirm 全套校验。
 * 显式携带 Bearer 时优先且仅按该 Token 鉴权（不可借 OWNER Session 越权）；非 OWNER 普通 Session 拒绝。
 */
export async function POST(request: Request) {
  const auth = await resolveCapabilityAuth(request.headers);
  if (!auth.ok) {
    return apiError(auth.status, auth.message, null, { headers: ADMIN_CORS_HEADERS });
  }
  const parsed = invokeBodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return apiError(400, '请求格式错误', parsed.error.flatten().fieldErrors, { headers: ADMIN_CORS_HEADERS });
  }
  try {
    const result = await getCapabilityRegistry().invoke(
      parsed.data.domain,
      parsed.data.verb,
      parsed.data.params,
      auth.ctx,
    );
    return apiSuccess(result, { headers: ADMIN_CORS_HEADERS });
  } catch (error) {
    if (error instanceof CapabilityError) {
      return apiError(error.status, error.message, error.details, { headers: ADMIN_CORS_HEADERS });
    }
    console.error(`能力分派 ${parsed.data.domain}_${parsed.data.verb} 失败:`, error);
    return apiError(500, '能力执行失败', null, { headers: ADMIN_CORS_HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
