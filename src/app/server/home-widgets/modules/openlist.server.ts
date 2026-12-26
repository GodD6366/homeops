import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asString,
  failedWidget,
  isRecord,
  resolveServiceBaseUrl,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetContext, HomeWidgetModule, HomeWidgetResult, HomeWidgetStat } from '@/app/server/home-widgets/types';


export interface OpenListStatus {
  version: string;
  indexed: boolean | null;
  mounted: boolean | null;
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

function flagStat(label: string, value: boolean | null, warnWhenOff: boolean): HomeWidgetStat {
  if (value == null) return { label, value: '--' };
  return {
    label,
    value: value ? '开启' : '关闭',
    tone: value ? 'good' : (warnWhenOff ? 'warning' : 'normal'),
  };
}

export function parseOpenListSettings(value: unknown): OpenListStatus | null {
  if (!isRecord(value)) return null;
  const record = isRecord(value.data) ? value.data : value;
  const version = asString(record.version)?.split(/\s+/)[0];
  if (!version) return null;
  return {
    version,
    indexed: asFlag(record.allow_indexed),
    mounted: asFlag(record.allow_mounted),
  };
}

export function buildOpenListHomeWidget(status: OpenListStatus | null): HomeWidgetResult {
  if (!status) return failedWidget('openlist', 'OpenList 暂不可用');
  return {
    id: 'openlist',
    ok: true,
    stats: [
      { label: '版本', value: status.version },
      flagStat('索引', status.indexed, false),
      flagStat('挂载', status.mounted, true),
    ],
    error: null,
  };
}

export const openListHomeWidget: HomeWidgetModule = {
  id: 'openlist',
  label: 'OpenList',
  description: '读取 OpenList 的版本、索引和挂载开关。',
  version: 1,
  configKeys: [],
  sensitiveConfigKeys: [],
  agentInstructions: '只读请求卡片地址的 /api/public/settings；不得上传、删除或修改存储配置。',
  async fetch(context?: HomeWidgetContext) {
    const baseUrl = resolveServiceBaseUrl(undefined, context?.serviceUrl, '');
    if (!baseUrl) throw new Error('未配置服务地址');
    try {
      const response = await axios.get<unknown>(`${baseUrl}/api/public/settings`, {
        timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
        validateStatus: () => true,
      });
      if (response.status >= 400) return failedWidget('openlist', 'OpenList 暂不可用');
      if (isRecord(response.data) && typeof response.data.code === 'number' && response.data.code !== 200) {
        return failedWidget('openlist', 'OpenList 暂不可用');
      }
      return buildOpenListHomeWidget(parseOpenListSettings(response.data));
    } catch {
      return failedWidget('openlist', 'OpenList 暂不可用');
    }
  },
};
