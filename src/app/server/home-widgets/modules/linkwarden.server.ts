import axios from 'axios';

import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asNumber,
  failedWidget,
  formatCompactNumber,
  isRecord,
  normalizeBaseUrl,
  type UnknownRecord,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule } from '@/app/server/home-widgets/types';

function unwrapList(value: unknown): UnknownRecord[] {
  const candidate = isRecord(value) && Array.isArray(value.response) ? value.response : value;
  return Array.isArray(candidate) ? candidate.filter(isRecord) : [];
}

export const linkwardenHomeWidget: HomeWidgetModule = {
  id: 'linkwarden',
  label: 'Linkwarden',
  description: '读取链接、集合和标签数量。',
  version: 1,
  configKeys: ['LINKWARDEN_URL', 'LINKWARDEN_API_KEY'],
  sensitiveConfigKeys: ['LINKWARDEN_API_KEY'],
  agentInstructions: '只调用 Linkwarden 的集合和标签读取接口。',
  async fetch() {
    const url = process.env.LINKWARDEN_URL?.trim();
    const apiKey = process.env.LINKWARDEN_API_KEY?.trim();
    if (!url || !apiKey) return failedWidget('linkwarden', '请在后台配置 Linkwarden');
    const headers = { Authorization: `Bearer ${apiKey}` };
    const [collectionsResponse, tagsResponse] = await Promise.all([
      axios.get<unknown>(`${normalizeBaseUrl(url)}/api/v1/collections`, { headers, timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS }),
      axios.get<unknown>(`${normalizeBaseUrl(url)}/api/v1/tags`, { headers, timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS }),
    ]);
    const collections = unwrapList(collectionsResponse.data);
    const tags = unwrapList(tagsResponse.data);
    const links = collections.reduce((total, collection) => {
      const count = isRecord(collection._count) ? asNumber(collection._count.links) : 0;
      return total + count;
    }, 0);
    return {
      id: 'linkwarden',
      ok: true,
      stats: [
        { label: '链接', value: formatCompactNumber(links) },
        { label: '集合', value: String(collections.length) },
        { label: '标签', value: String(tags.length) },
      ],
      error: null,
    };
  },
};
