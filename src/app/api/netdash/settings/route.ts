import { NextRequest } from 'next/server';

import {
  getNetDashSettingsForDisplay,
  isNetDashSettingKey,
  updateAppSettings,
} from '@/app/server/app-config.server';
import { getNetDashConfig, saveNetDashConfig } from '@/app/server/netdash-config.server';
import { requireScope } from '@/app/server/auth/guard.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

type NetDashSettingsPayload = {
  config?: unknown;
  settings?: unknown;
};

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    const [config, settings] = await Promise.all([
      getNetDashConfig(),
      getNetDashSettingsForDisplay(),
    ]);
    return SUCCESS({ config, settings, canEdit: true }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('读取 NetDash 配置失败:', error);
    return ERROR({ message: '读取大盘配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const PUT = async (request: NextRequest): Promise<Response> => {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  if (!isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: CORS_HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: CORS_HEADERS });
  }

  try {
    const body = await request.json() as NetDashSettingsPayload;
    if (body.settings !== undefined) {
      if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
        return ERROR({ message: '大盘连接配置格式错误' }, { status: 400, headers: CORS_HEADERS });
      }
      const settings = Object.entries(body.settings as Record<string, unknown>);
      if (settings.some(([key]) => !isNetDashSettingKey(key))) {
        return ERROR({ message: '包含不支持的大盘连接配置' }, { status: 400, headers: CORS_HEADERS });
      }
    }

    if (body.settings !== undefined) {
      await updateAppSettings(Object.entries(body.settings as Record<string, unknown>).map(([key, value]) => ({ key, value })));
    }
    const config = await saveNetDashConfig(body.config ?? body);
    const settings = await getNetDashSettingsForDisplay();
    return SUCCESS({ config, settings, message: '大盘配置已保存' }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('保存 NetDash 配置失败:', error);
    return ERROR({ message: error instanceof Error ? error.message : '大盘配置保存失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
