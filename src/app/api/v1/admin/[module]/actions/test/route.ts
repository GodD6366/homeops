import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { testAiUsageConnection } from '@/app/server/ai-usage.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';

export const dynamic = 'force-dynamic';

/** POST /api/v1/admin/:module/actions/test —— 用当前配置执行连接测试。 */
export async function POST(request: Request, { params }: { params: Promise<{ module: string }> }) {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;

  const { module } = await params;
  try {
    switch (module) {
      case 'ai-usage': {
        const result = await testAiUsageConnection();
        return apiSuccess(result, result.ok ? undefined : { status: 400 });
      }
      case 'netdash': {
        await getNetDashConfig();
        return apiSuccess({ ok: true, message: 'NetDash 配置已加载' });
      }
      default:
        return apiError(404, `不支持的模块: ${module}`);
    }
  } catch (error) {
    console.error(`连接测试失败 (${module}):`, error);
    return apiError(400, error instanceof Error ? error.message : '连接测试失败');
  }
}
