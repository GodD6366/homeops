import { z } from 'zod';

import { requireScope } from '@/app/server/auth/guard.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { AiUsageManagementError } from '@/app/server/ai-usage-management-source.server';
import { CORS_HEADERS } from '@/app/utils';

export const policyInput = z.object({ sourceId: z.string().regex(/^[a-f0-9]{64}$/), enabled: z.boolean(), homeGroupId: z.number().int().positive().safe() }).strict();
export const switchInput = z.object({ sourceId: z.string().regex(/^[a-f0-9]{64}$/), targetGroupId: z.number().int().positive().safe(), expectedHomeGroupId: z.number().int().positive().safe().optional() }).strict();

/** 管理 API 一律独立鉴权，不依赖公开页面是否展示按钮。 */
export async function managementApi(request: Request, action: () => Promise<unknown>) {
  const options = { headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' } };
  try {
    const guard = await requireScope(request.headers, 'admin:settings');
    if (!guard.ok) return guard.response;
    if (!(await isFeatureEnabled('aiUsage'))) return apiError(404, 'AI 用量模块未启用', null, options);
    if (request.method !== 'GET' && !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return apiError(415, '请求内容必须是 JSON', null, options);
    return apiSuccess(await action(), options);
  } catch (error) {
    if (error instanceof AiUsageManagementError) return apiError(error.status, error.message, null, options);
    if (error instanceof z.ZodError || error instanceof SyntaxError) return apiError(400, '请求参数格式错误', null, options);
    console.error('[ai-usage] 管理操作失败:', error instanceof Error ? error.name : 'UnknownError');
    return apiError(500, '管理操作失败，请刷新后重试', null, options);
  }
}

export function parseManagementKeyId(raw: string) {
  const id = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(id) || id <= 0) throw new AiUsageManagementError(400, 'Key ID 无效');
  return id;
}
