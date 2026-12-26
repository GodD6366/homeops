import { UptimeRobotClient } from '@/app/server/netdash-uptimerobot.server';
import type { UptimeRobotMonitor } from '@/app/server/netdash-uptimerobot.server';
import { HOME_WIDGET_REQUEST_TIMEOUT_MS, failedWidget } from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';

export function buildUptimeRobotHomeWidget(monitors: UptimeRobotMonitor[]): HomeWidgetResult {
  const sitesUp = monitors.filter((monitor) => monitor.status === 'up').length;
  const sitesDown = monitors.filter((monitor) => monitor.status === 'down').length;
  const uptimeValues = monitors.map((monitor) => monitor.uptimeRatio).filter((value): value is number => value !== null);
  const uptime = uptimeValues.length > 0
    ? uptimeValues.reduce((total, value) => total + value, 0) / uptimeValues.length
    : null;
  return {
    id: 'uptime',
    ok: true,
    stats: [
      { label: '在线', value: String(sitesUp), tone: 'good' },
      { label: '离线', value: String(sitesDown), tone: sitesDown > 0 ? 'warning' : 'normal' },
      {
        label: '30 天',
        value: uptime === null ? '--' : `${uptime.toFixed(2)}%`,
        tone: uptime === null ? 'normal' : uptime >= 99 ? 'good' : 'warning',
      },
      { label: '监控', value: String(monitors.length) },
    ],
    error: null,
  };
}

export const uptimeHomeWidget: HomeWidgetModule = {
  id: 'uptime',
  label: 'UptimeRobot',
  description: '读取公网监控项状态与 30 天平均可用率。',
  version: 1,
  configKeys: ['UPTIMEROBOT_API_KEY', 'UPTIMEROBOT_STATUS_PAGE_URL', 'NETDASH_RECOVERY_MONITOR_IDS'],
  sensitiveConfigKeys: ['UPTIMEROBOT_API_KEY'],
  agentInstructions: '仅查询监控状态；不得通过此模块暂停、编辑或删除监控项。',
  async fetch() {
    const configuredIds = new Set(
      String(process.env.NETDASH_RECOVERY_MONITOR_IDS ?? '')
        .split(/[\s,，;；]+/)
        .map(Number)
        .filter((id) => Number.isSafeInteger(id) && id > 0),
    );
    const snapshot = await new UptimeRobotClient({
      apiKey: process.env.UPTIMEROBOT_API_KEY,
      statusPageUrl: process.env.UPTIMEROBOT_STATUS_PAGE_URL,
      timeoutMs: HOME_WIDGET_REQUEST_TIMEOUT_MS,
    }).getSnapshot();
    const monitors = configuredIds.size > 0
      ? snapshot.monitors.filter((monitor) => configuredIds.has(monitor.id))
      : snapshot.monitors;
    if (monitors.length === 0) return failedWidget('uptime', '未找到已配置监控项');
    return buildUptimeRobotHomeWidget(monitors);
  },
};
