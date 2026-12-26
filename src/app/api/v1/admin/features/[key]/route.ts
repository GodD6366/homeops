import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import {
  getFeatureStates,
  setFeatureAnonymousRead,
  setFeatureEnabled,
} from '@/app/server/features/features.server';
import { FEATURE_DEFINITIONS, isFeatureAvailable, isFeatureKey } from '@/app/server/features/manifest';
import { updateFeatureSchema } from '@/app/server/schemas/v1';

export const dynamic = 'force-dynamic';

/** PUT /api/v1/admin/features/:key —— 更新核心模块或独立插件运行开关（同步启停插件后台任务）。 */
export async function PUT(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const guard = await requireScope(request.headers, 'admin:features');
  if (!guard.ok) return guard.response;

  const { key } = await params;
  if (!isFeatureKey(key)) {
    return apiError(400, `不支持的功能开关: ${key}`);
  }
  const parsed = updateFeatureSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return apiError(400, '参数格式错误', parsed.error.flatten().fieldErrors);
  }
  if (parsed.data.enabled && !isFeatureAvailable(key)) {
    return apiError(
      400,
      `模块「${FEATURE_DEFINITIONS[key].label}」已被环境变量禁用（FEATURE_${key.toUpperCase()}_AVAILABLE=false）`,
    );
  }
  if (parsed.data.anonymousRead !== undefined && !FEATURE_DEFINITIONS[key].anonymousRead) {
    return apiError(400, `模块「${FEATURE_DEFINITIONS[key].label}」不支持匿名只读`);
  }

  const taskAction = await setFeatureEnabled(key, parsed.data.enabled);
  if (parsed.data.anonymousRead !== undefined) {
    await setFeatureAnonymousRead(key, parsed.data.anonymousRead);
  }
  const states = await getFeatureStates();
  const state = states.find((item) => item.key === key) ?? null;
  return apiSuccess({
    key,
    enabled: parsed.data.enabled,
    anonymousRead: parsed.data.anonymousRead ?? state?.anonymousRead ?? null,
    taskAction,
    state,
  });
}
