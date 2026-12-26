import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  failedWidget,
  formatCompactNumber,
  isRecord,
  normalizeBaseUrl,
  type UnknownRecord,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';

function readCount(stats: UnknownRecord, key: string): number {
  const value = stats[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Karakeep 返回字段 ${key} 无效`);
  }
  return value;
}

export function buildKarakeepHomeWidget(value: unknown): HomeWidgetResult {
  if (!isRecord(value)) throw new Error('Karakeep 返回格式无效');
  const stats = isRecord(value.data) ? value.data : value;
  return {
    id: 'karakeep',
    ok: true,
    stats: [
      { label: '收藏', value: formatCompactNumber(readCount(stats, 'numBookmarks')) },
      { label: '列表', value: formatCompactNumber(readCount(stats, 'numLists')) },
      { label: '标签', value: formatCompactNumber(readCount(stats, 'numTags')) },
      { label: '高亮', value: formatCompactNumber(readCount(stats, 'numHighlights')) },
    ],
    error: null,
  };
}

export const karakeepHomeWidget: HomeWidgetModule = {
  id: 'karakeep',
  label: 'Karakeep',
  description: '读取当前用户的收藏、列表、标签和高亮数量。',
  version: 1,
  configKeys: ['KARAKEEP_URL', 'KARAKEEP_API_KEY'],
  sensitiveConfigKeys: ['KARAKEEP_API_KEY'],
  agentInstructions: '仅调用当前用户统计接口，不读取收藏正文。',
  async fetch() {
    const url = process.env.KARAKEEP_URL?.trim();
    const apiKey = process.env.KARAKEEP_API_KEY?.trim();
    if (!url || !apiKey) return failedWidget('karakeep', '请在后台配置 Karakeep Token');
    const response = await axios.get<unknown>(`${normalizeBaseUrl(url)}/api/v1/users/me/stats`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
    });
    return buildKarakeepHomeWidget(response.data);
  },
};
