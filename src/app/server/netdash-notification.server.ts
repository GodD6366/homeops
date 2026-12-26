import { getRepositories } from '@/app/server/repositories';
import {
  isSystemNotificationConfigured,
  sendSystemNotification,
} from '@/app/server/notification.server';
import { utcDayjs } from '@/app/server/time.server';
import { netdashAnomalyEventKey } from '@/app/server/netdash-anomaly-history.server';
import type { AnomalyEventRow } from '@/app/server/repositories/netdash.repository';

const NOTIFICATION_RETRY_MS = 5 * 60_000;
const MAX_NOTIFICATION_EVENTS = 20;

// 持续确认期（如未来新增 WAN 线路抖动类规则可在此配置防抖窗口）
const WAN_LINE_CONFIRM_MS = 5 * 60_000;
const WAN_LINE_RULE_IDS = new Set<string>(['wan-line']);

const SERVICE_LABELS: Record<string, string> = {
  router: '主路由',
  nikki: 'Nikki',
  chinadns: 'ChinaDNS-NG',
  adguard: 'AdGuard',
  network: '网络服务',
};

export interface NetDashCriticalNotification {
  title: string;
  content: string;
}

/**
 * 发送 NetDash 自愈或恢复流程消息；返回 false 表示未配置或推送失败。
 * 直接走系统核心通知通道（Bark）。
 */
export async function sendNetDashNotification(
  title: string,
  content: string,
): Promise<boolean> {
  if (!(await isSystemNotificationConfigured())) return false;
  const result = await sendSystemNotification({
    title,
    content,
    level: 'timeSensitive',
    group: 'netdash',
  });
  if (!result.ok) {
    console.error('NetDash 通知推送失败:', result.message);
    return false;
  }
  return true;
}

/** 将待通知的严重异常合并为一条系统告警消息，避免同一轮检测连续推送多条。 */
export function formatNetDashCriticalNotification(
  events: Array<Pick<AnomalyEventRow, 'service' | 'title' | 'evidence' | 'entity' | 'startedAt'>>,
): NetDashCriticalNotification {
  const title = events.length === 1
    ? `🚨 [NetDash] ${events[0].title}`
    : `🚨 [NetDash] ${events.length} 个严重网络问题`;
  const lines = [
    `### 发现 ${events.length} 个严重网络问题`,
    ...events.flatMap((event) => {
      const service = SERVICE_LABELS[event.service] ?? event.service;
      const entity = event.entity ? ` · ${event.entity}` : '';
      return [
        `- **${service}${entity}：${event.title}**`,
        `  ${event.evidence}`,
        `  发现时间：${utcDayjs(Number(event.startedAt)).format('YYYY-MM-DD HH:mm:ss')}`,
      ];
    }),
  ];
  return { title, content: lines.join('\n') };
}

/** 将本轮已恢复的曾告警严重异常格式化为恢复通知。 */
export function formatNetDashRecoveryNotification(
  events: Array<Pick<AnomalyEventRow, 'service' | 'title' | 'entity' | 'startedAt' | 'endedAt'>>,
): NetDashCriticalNotification {
  const title = events.length === 1
    ? `✅ [NetDash] 已恢复：${events[0].title}`
    : `✅ [NetDash] ${events.length} 个严重网络问题已恢复`;
  const lines = [
    `### ${events.length} 个严重网络问题已恢复`,
    ...events.flatMap((event) => {
      const service = SERVICE_LABELS[event.service] ?? event.service;
      const entity = event.entity ? ` · ${event.entity}` : '';
      const durationMin = Math.max(
        1,
        Math.round(((Number(event.endedAt ?? event.startedAt)) - Number(event.startedAt)) / 60_000),
      );
      return [
        `- **${service}${entity}：${event.title}**（持续约 ${durationMin} 分钟）`,
      ];
    }),
  ];
  return { title, content: lines.join('\n') };
}

export function filterConfirmablePendingEvents(
  events: AnomalyEventRow[],
  now: number,
  activeKeys: ReadonlySet<string>,
): AnomalyEventRow[] {
  return events.filter((event) => {
    if (!WAN_LINE_RULE_IDS.has(event.ruleId)) return true;
    const startedAt = Number(event.startedAt);
    if (now - startedAt < WAN_LINE_CONFIRM_MS) return false;
    return activeKeys.has(netdashAnomalyEventKey(event.ruleId, event.entity, event.service));
  });
}

/**
 * 通过系统核心通知通道（Bark）推送尚未通知的 CRITICAL 异常。
 * 成功后持久化 notifiedAt；失败后至少等待 5 分钟再重试。
 */
export async function notifyPendingNetDashCriticalAnomalies(
  now = Date.now(),
  activeKeys: ReadonlySet<string> = new Set(),
): Promise<void> {
  if (!(await isSystemNotificationConfigured())) return;

  const repositories = getRepositories();
  const attemptedAt = BigInt(now);
  const retryBefore = BigInt(now - NOTIFICATION_RETRY_MS);
  const pending = await repositories.netdash.listPendingCriticalAnomalyNotifications(
    retryBefore,
    MAX_NOTIFICATION_EVENTS,
  );
  const confirmable = filterConfirmablePendingEvents(pending, now, activeKeys);
  const claimed: AnomalyEventRow[] = [];
  for (const event of confirmable) {
    if (await repositories.netdash.claimAnomalyNotification(event.id, attemptedAt, retryBefore)) {
      claimed.push(event);
    }
  }
  if (claimed.length === 0) return;

  const message = formatNetDashCriticalNotification(claimed);
  const result = await sendSystemNotification({
    ...message,
    level: 'timeSensitive',
    group: 'netdash',
  });
  if (!result.ok) {
    throw new Error(`NetDash 严重异常通知推送失败: ${result.message}`);
  }
  await repositories.netdash.markAnomalyNotificationsSent(
    claimed.map((event) => event.id),
    attemptedAt,
  );
}

/** 严重异常恢复后推送闭环通知。 */
export async function notifyRecoveredNetDashCriticalAnomalies(
  events: AnomalyEventRow[],
): Promise<void> {
  if (events.length === 0) return;
  const message = formatNetDashRecoveryNotification(events);
  await sendNetDashNotification(message.title, message.content);
}
