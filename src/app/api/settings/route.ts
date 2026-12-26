import { NextRequest } from 'next/server';
import { requireScope } from '@/app/server/auth/guard.server';

import {
  getAppSettingsForDisplay,
  resetAppFeature,
  resetAppSetting,
  updateAppFeature,
  updateAppSetting,
} from '@/app/server/app-config.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

export const GET = async (request: NextRequest) => {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    const result = await getAppSettingsForDisplay();
    return SUCCESS({ ...result, canEdit: true }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('读取应用配置失败:', error);
    return ERROR({ message: '读取配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const PUT = async (request: NextRequest) => {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    const body = await request.json() as { key?: unknown; value?: unknown; feature?: unknown };
    if (body.feature !== undefined) {
      const feature = body.feature;
      if (!feature || typeof feature !== 'object') {
        return ERROR({ message: '功能开关格式错误' }, { status: 400, headers: CORS_HEADERS });
      }
      const item = feature as { key?: unknown; value?: unknown };
      if ((item as { reset?: unknown }).reset === true) await resetAppFeature(item.key);
      else await updateAppFeature(item.key, item.value);
    } else if ((body as { reset?: unknown }).reset === true) {
      await resetAppSetting(body.key);
    } else {
      await updateAppSetting(body.key, body.value);
    }
    return SUCCESS({ ...(await getAppSettingsForDisplay()), canEdit: true, message: '配置已更新' }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('更新应用配置失败:', error);
    return ERROR({ message: error instanceof Error ? error.message : '更新配置失败' }, { status: 400, headers: CORS_HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
