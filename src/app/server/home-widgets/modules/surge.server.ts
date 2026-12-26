import { failedWidget } from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';

const MODE_LABELS: Record<string, string> = {
  rule: '规则',
  global: '全局',
  direct: '直连',
};

export interface SurgeWidgetInput {
  mode: string;
  upload: number | null;
  download: number | null;
  devices: number | null;
}

function formatRate(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const unitIndex = Math.min(Math.floor(Math.log(bytesPerSecond) / Math.log(1024)), units.length - 1);
  const value = bytesPerSecond / (1024 ** unitIndex);
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

export function buildSurgeHomeWidget(input: SurgeWidgetInput): HomeWidgetResult {
  const modeLabel = MODE_LABELS[input.mode];
  if (!modeLabel && input.upload == null && input.download == null) {
    return failedWidget('surge', 'Surge 暂不可用');
  }
  return {
    id: 'surge',
    ok: true,
    stats: [
      { label: '模式', value: modeLabel ?? '未知', tone: input.mode === 'global' ? 'warning' : 'normal' },
      { label: '上行', value: input.upload == null ? '--' : formatRate(input.upload) },
      { label: '下行', value: input.download == null ? '--' : formatRate(input.download) },
      { label: '设备', value: input.devices == null ? '--' : String(input.devices) },
    ],
    error: null,
  };
}

export const surgeHomeWidget: HomeWidgetModule = {
  id: 'surge',
  label: 'Surge',
  description: '读取 Surge 的接管模式、实时流量和设备数。',
  version: 1,
  configKeys: ['SURGE_URL', 'SURGE_API_KEY'],
  sensitiveConfigKeys: ['SURGE_API_KEY'],
  agentInstructions: '只读查询接管模式、实时流量和设备数量；不得切换模式、修改规则或断开设备。使用环境变量中的地址和密钥，不使用卡片上的网页地址。',
  async fetch() {
    return failedWidget('surge', 'Surge 监控已停用');
  },
};
