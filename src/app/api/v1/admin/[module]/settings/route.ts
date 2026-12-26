import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import {
  getAppSettingsForDisplay,
  getNetDashSettingsForDisplay,
  resetAppSetting,
  updateAppSetting,
} from '@/app/server/app-config.server';
import { getAiUsageConfigForDisplay, updateAiUsageConfig } from '@/app/server/ai-usage-config.server';
import { getMaskedConfig, mapFrontendFieldsToDb } from '@/app/server/ai-config.server';
import { getRepositories } from '@/app/server/repositories';
import type { AIConfigPatch } from '@/app/server/repositories/ai-config.repository';
import { settingsUpdateSchema } from '@/app/server/schemas/v1';

export const dynamic = 'force-dynamic';

type Module = 'global' | 'ai-usage' | 'netdash' | 'ai-config';

function isModule(value: string): value is Module {
  return ['global', 'ai-usage', 'netdash', 'ai-config'].includes(value);
}

/** GET /api/v1/admin/:module/settings —— 模块设置（敏感值脱敏）。 */
export async function GET(request: Request, { params }: { params: Promise<{ module: string }> }) {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;

  const { module } = await params;
  if (!isModule(module)) return apiError(404, `不支持的模块: ${module}`);

  try {
    switch (module) {
      case 'ai-usage':
        return apiSuccess({ config: await getAiUsageConfigForDisplay() });
      case 'ai-config':
        return apiSuccess(await getMaskedConfig());
      case 'netdash':
        return apiSuccess({ settings: await getNetDashSettingsForDisplay(), canEdit: true });
      default:
        return apiSuccess({ ...(await getAppSettingsForDisplay()), canEdit: true });
    }
  } catch (error) {
    console.error(`读取模块设置失败 (${module}):`, error);
    return apiError(500, '读取设置失败');
  }
}

/** PUT /api/v1/admin/:module/settings —— 更新模块设置。 */
export async function PUT(request: Request, { params }: { params: Promise<{ module: string }> }) {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;

  const { module } = await params;
  if (!isModule(module)) return apiError(404, `不支持的模块: ${module}`);
  const body = await request.json().catch(() => null);

  try {
    switch (module) {
      case 'ai-usage': {
        const config = await updateAiUsageConfig(body);
        return apiSuccess({ config, message: 'AI 用量配置已保存' });
      }
      case 'ai-config': {
        const updateData = mapFrontendFieldsToDb(body ?? {});
        if (Object.keys(updateData).length === 0) return apiError(400, '没有需要更新的字段');
        await getRepositories().aiConfig.updateFirst(updateData as AIConfigPatch);
        return apiSuccess({ ...(await getMaskedConfig()), message: 'AI 配置已更新' });
      }
      case 'netdash': {
        const parsed = settingsUpdateSchema.safeParse(body);
        if (!parsed.success) return apiError(400, '参数格式错误', parsed.error.flatten().fieldErrors);
        if (parsed.data.reset === true) await resetAppSetting(parsed.data.key);
        else await updateAppSetting(parsed.data.key, parsed.data.value);
        return apiSuccess({ settings: await getNetDashSettingsForDisplay(), message: '配置已更新' });
      }
      default: {
        const parsed = settingsUpdateSchema.safeParse(body);
        if (!parsed.success) return apiError(400, '参数格式错误', parsed.error.flatten().fieldErrors);
        if (parsed.data.reset === true) await resetAppSetting(parsed.data.key);
        else await updateAppSetting(parsed.data.key, parsed.data.value);
        return apiSuccess({ ...(await getAppSettingsForDisplay()), message: '配置已更新' });
      }
    }
  } catch (error) {
    console.error(`更新模块设置失败 (${module}):`, error);
    return apiError(400, error instanceof Error ? error.message : '更新设置失败');
  }
}
