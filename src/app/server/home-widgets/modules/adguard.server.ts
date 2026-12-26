import { createAdGuardClientFromEnv } from '@/app/server/netdash-adguard.server';
import { formatCompactNumber } from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';
import type { AdGuardStats, AdGuardStatus } from '@/app/server/netdash-adguard.server';

export interface AdGuardWidgetInput {
  status: Pick<AdGuardStatus, 'protectionEnabled'> | null;
  stats: Pick<AdGuardStats, 'numDnsQueries' | 'numBlockedFiltering' | 'blockRate'> | null;
}

export function buildAdGuardHomeWidget(input: AdGuardWidgetInput): HomeWidgetResult {
  const { status, stats } = input;
  if (!status && !stats) {
    return { id: 'adguard', ok: false, stats: [], error: 'AdGuard 暂不可用' };
  }
  return {
    id: 'adguard',
    ok: true,
    stats: [
      { label: '查询', value: stats ? formatCompactNumber(stats.numDnsQueries) : '--' },
      { label: '拦截', value: stats ? formatCompactNumber(stats.numBlockedFiltering) : '--' },
      { label: '拦截率', value: stats ? `${stats.blockRate.toFixed(1)}%` : '--' },
      {
        label: '防护',
        value: status ? (status.protectionEnabled ? '开启' : '关闭') : '--',
        tone: status ? (status.protectionEnabled ? 'good' : 'warning') : 'normal',
      },
    ],
    error: null,
  };
}

export const adguardHomeWidget: HomeWidgetModule = {
  id: 'adguard',
  label: 'AdGuard Home',
  description: '读取 AdGuard Home 的查询量、拦截率与防护开关状态。',
  version: 1,
  configKeys: ['ADGUARD_URL', 'ADGUARD_USERNAME', 'ADGUARD_PASSWORD', 'ADGUARD_DOMAIN_FILTER'],
  sensitiveConfigKeys: ['ADGUARD_PASSWORD'],
  agentInstructions: '只读查询 AdGuard Home 的状态与统计；不得修改过滤规则、暂停保护或调整 DNS 配置。',
  async fetch() {
    const client = createAdGuardClientFromEnv();
    const [status, stats] = await Promise.all([client.getStatus(), client.getStats()]);
    return buildAdGuardHomeWidget({ status, stats });
  },
};
