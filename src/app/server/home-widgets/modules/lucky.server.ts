import { LuckyClient } from '@/app/server/lucky.server';
import {
  HOME_WIDGET_REQUEST_TIMEOUT_MS,
  asString,
  failedWidget,
  formatTrafficValue,
  isRecord,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule } from '@/app/server/home-widgets/types';

export const luckyHomeWidget: HomeWidgetModule = {
  id: 'lucky',
  label: 'Lucky',
  description: '读取 Lucky 入口连接数与流量统计。',
  version: 1,
  configKeys: ['LUCKY_URL', 'LUCKY_OPEN_TOKEN'],
  sensitiveConfigKeys: ['LUCKY_OPEN_TOKEN'],
  agentInstructions: '仅使用 Lucky 状态读取接口，不执行端口转发、证书或路由变更。',
  async fetch() {
    const baseUrl = process.env.LUCKY_URL?.trim();
    const openToken = process.env.LUCKY_OPEN_TOKEN?.trim();
    if (!baseUrl || !openToken) return failedWidget('lucky', '请在后台配置 Lucky');
    const data = await LuckyClient.init({
      enabled: true,
      baseUrl,
      openToken,
      timeout: HOME_WIDGET_REQUEST_TIMEOUT_MS,
    }).getLuckyStatusInfo();
    if (!isRecord(data)) throw new Error('Lucky 返回格式无效');
    if (data.success === false) throw new Error(asString(data.message) ?? 'Lucky 请求失败');
    return {
      id: 'lucky',
      ok: true,
      stats: [
        { label: '连接数', value: String(data.connections ?? '--') },
        { label: '流量 In', value: formatTrafficValue(data.trafficIn) },
        { label: '流量 Out', value: formatTrafficValue(data.trafficOut) },
      ],
      error: null,
    };
  },
};
