import { requireScope } from '@/app/server/auth/guard.server';
import { apiSuccess } from '@/app/server/api-response';
import { getFeatureStates } from '@/app/server/features/features.server';
import { BUILTIN_PLUGIN_MANIFESTS } from '@/plugins/manifests';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/features —— 全部核心模块与独立插件状态。 */
export async function GET(request: Request) {
  const guard = await requireScope(request.headers, 'admin:features');
  if (!guard.ok) return guard.response;
  const states = await getFeatureStates();
  return apiSuccess({ features: states, plugins: BUILTIN_PLUGIN_MANIFESTS });
}
