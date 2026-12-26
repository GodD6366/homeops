import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asString,
  failedWidget,
  isRecord,
  resolveServiceBaseUrl,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetContext, HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';


export interface NotebookWidgetInput {
  version: string;
  dbStatus: string;
  hasUpdate: boolean;
  notebooks: number | null;
  models: number | null;
}

function countItems(value: unknown): number | null {
  if (Array.isArray(value)) return value.length;
  if (!isRecord(value)) return null;
  if (Array.isArray(value.data)) return value.data.length;
  if (Array.isArray(value.items)) return value.items.length;
  return null;
}

export function parseNotebookConfig(value: unknown): Pick<NotebookWidgetInput, 'version' | 'dbStatus' | 'hasUpdate'> | null {
  if (!isRecord(value)) return null;
  const version = asString(value.version);
  if (!version) return null;
  return {
    version,
    dbStatus: asString(value.dbStatus) ?? '',
    hasUpdate: value.hasUpdate === true,
  };
}

export function buildNotebookHomeWidget(input: NotebookWidgetInput | null): HomeWidgetResult {
  if (!input) return failedWidget('notebook', 'Open Notebook 暂不可用');
  const dbOnline = input.dbStatus === 'online' || input.dbStatus === 'healthy';
  return {
    id: 'notebook',
    ok: true,
    stats: [
      { label: '版本', value: input.version, tone: input.hasUpdate ? 'warning' : 'normal' },
      { label: '数据库', value: dbOnline ? '在线' : (input.dbStatus || '未知'), tone: dbOnline ? 'good' : 'warning' },
      { label: '笔记', value: input.notebooks == null ? '--' : String(input.notebooks) },
      { label: '模型', value: input.models == null ? '--' : String(input.models) },
    ],
    error: null,
  };
}

async function readJson(url: string): Promise<unknown | null> {
  try {
    const response = await axios.get<unknown>(url, {
      timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
      validateStatus: () => true,
    });
    return response.status < 400 ? response.data : null;
  } catch {
    return null;
  }
}

export const notebookHomeWidget: HomeWidgetModule = {
  id: 'notebook',
  label: 'Open Notebook',
  description: '读取 Open Notebook 的版本、数据库状态、笔记数和模型数。',
  version: 1,
  configKeys: [],
  sensitiveConfigKeys: [],
  agentInstructions: '只读请求 /api/config、/api/notebooks 和 /api/models；不得创建笔记、修改模型或触发同步。',
  async fetch(context?: HomeWidgetContext) {
    const baseUrl = resolveServiceBaseUrl(undefined, context?.serviceUrl, '');
    if (!baseUrl) throw new Error('未配置服务地址');
    const [config, notebooks, models] = await Promise.all([
      readJson(`${baseUrl}/api/config`),
      readJson(`${baseUrl}/api/notebooks`),
      readJson(`${baseUrl}/api/models`),
    ]);
    const parsed = parseNotebookConfig(config);
    if (!parsed) return failedWidget('notebook', 'Open Notebook 暂不可用');
    return buildNotebookHomeWidget({
      ...parsed,
      notebooks: countItems(notebooks),
      models: countItems(models),
    });
  },
};
