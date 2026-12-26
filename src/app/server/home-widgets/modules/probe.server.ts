import axios from 'axios';

import { HOME_WIDGET_REQUEST_TIMEOUT_MS, failedWidget } from '@/app/server/home-widgets/shared';
import type { HomeWidgetContext, HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';

/** 2xx/3xx 在线。401/403 表示服务在，只是要登录。404 和 5xx 视为离线。 */
export function isProbeOnline(status: number): boolean {
  return (status >= 200 && status < 400) || status === 401 || status === 403;
}

export function buildProbeHomeWidget(online: boolean, latencyMs: number | null): HomeWidgetResult {
  return {
    id: 'probe',
    ok: true,
    stats: [
      { label: '状态', value: online ? '在线' : '离线', tone: online ? 'good' : 'warning' },
      {
        label: '延迟',
        value: latencyMs == null ? '--' : `${Math.max(0, Math.round(latencyMs))}ms`,
        tone: online ? 'normal' : 'warning',
      },
    ],
    error: null,
  };
}

function resolveProbeUrl(context?: HomeWidgetContext): string | null {
  const base = context?.serviceUrl?.trim();
  if (!base) return null;
  const path = context?.probePath?.trim() || '/health';
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  try {
    return new URL(normalizedPath, new URL(base).origin).toString();
  } catch {
    return null;
  }
}

export const probeHomeWidget: HomeWidgetModule = {
  id: 'probe',
  label: '探活',
  description: '按卡片地址和探活路径请求一次，展示是否在线与延迟。',
  version: 1,
  configKeys: [],
  sensitiveConfigKeys: [],
  agentInstructions: '只读请求该卡片的探活路径；路径为空时使用 /health。不得提交表单或附带密钥。',
  async fetch(context?: HomeWidgetContext) {
    const url = resolveProbeUrl(context);
    if (!url) return failedWidget('probe', '未配置服务地址');
    const started = Date.now();
    try {
      const response = await axios.get(url, {
        timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
        maxRedirects: 2,
        validateStatus: () => true,
      });
      const online = isProbeOnline(response.status);
      return buildProbeHomeWidget(online, Date.now() - started);
    } catch {
      return buildProbeHomeWidget(false, null);
    }
  },
};
