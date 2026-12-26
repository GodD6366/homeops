import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asString,
  failedWidget,
  formatRuntime,
  isRecord,
  resolveServiceBaseUrl,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetContext, HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';


export interface NewApiStatus {
  version: string;
  startTime: number | null;
  registerEnabled: boolean | null;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asFlag(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return null;
}

function statusRecord(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  if (isRecord(value.data) && (asString(value.data.version) || value.data.start_time != null)) return value.data;
  return value;
}

export function parseNewApiStatus(value: unknown): NewApiStatus | null {
  const record = statusRecord(value);
  const version = record ? asString(record.version) : undefined;
  if (!record || !version) return null;
  return {
    version,
    startTime: finiteNumber(record.start_time),
    registerEnabled: asFlag(record.register_enabled),
  };
}

export function buildNewApiHomeWidget(status: NewApiStatus | null, now = Date.now()): HomeWidgetResult {
  if (!status) return failedWidget('newapi', 'NewAPI 暂不可用');
  return {
    id: 'newapi',
    ok: true,
    stats: [
      { label: '版本', value: status.version },
      { label: '运行', value: status.startTime == null ? '--' : formatRuntime(status.startTime, now) },
      {
        label: '注册',
        value: status.registerEnabled == null ? '--' : (status.registerEnabled ? '开放' : '关闭'),
        tone: status.registerEnabled == null ? 'normal' : (status.registerEnabled ? 'good' : 'warning'),
      },
    ],
    error: null,
  };
}

export const newApiHomeWidget: HomeWidgetModule = {
  id: 'newapi',
  label: 'NewAPI',
  description: '读取 NewAPI 的版本、运行时长和注册开关。',
  version: 1,
  configKeys: [],
  sensitiveConfigKeys: [],
  agentInstructions: '只读请求卡片地址的 /api/status；不得创建令牌、修改用户或调整系统设置。',
  async fetch(context?: HomeWidgetContext) {
    const baseUrl = resolveServiceBaseUrl(undefined, context?.serviceUrl, '');
    if (!baseUrl) throw new Error('未配置服务地址');
    try {
      const response = await axios.get<unknown>(`${baseUrl}/api/status`, {
        timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
        validateStatus: () => true,
      });
      if (response.status >= 400) return failedWidget('newapi', 'NewAPI 暂不可用');
      return buildNewApiHomeWidget(parseNewApiStatus(response.data));
    } catch {
      return failedWidget('newapi', 'NewAPI 暂不可用');
    }
  },
};
