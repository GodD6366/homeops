import { getRepositories } from '@/app/server/repositories';
import type { NetDashAnomaly } from '@/app/server/netdash-anomaly.server';
import type { AnomalyEventRow } from '@/app/server/repositories/netdash.repository';

// NetDash 异常事件历史（PostgreSQL/SQLite 持久化）
// 同类异常（ruleId + entity/service）在去重窗口内合并为一条事件，记录起止时间与出现次数

export interface NetDashAnomalyEventRecord {
  id: number;
  ruleId: string;
  service: string;
  severity: string;
  title: string;
  evidence: string;
  entity: string;
  startedAt: number;
  lastSeenAt: number;
  endedAt: number | null;
  occurrences: number;
}

const ANOMALY_DEDUPE_GRACE_MS = 10 * 60_000; // 异常消失多久后视为已结束
const ANOMALY_RETENTION_MS = 7 * 24 * 60 * 60_000;
const ANOMALY_CLEANUP_INTERVAL_MS = 60 * 60_000;

let lastCleanupAt = 0;

/** 异常事件去重键（ruleId + entity/service），供历史记录与通知层复用。 */
export function netdashAnomalyEventKey(ruleId: string, entity: string | null, service: string): string {
  // entity 为空时退化为 service，避免多个数据源不可用异常互相覆盖
  return `${ruleId}\u0000${entity || service}`;
}

function toRecord(event: {
  id: number;
  ruleId: string;
  service: string;
  severity: string;
  title: string;
  evidence: string;
  entity: string;
  startedAt: bigint;
  lastSeenAt: bigint;
  endedAt: bigint | null;
  occurrences: number;
}): NetDashAnomalyEventRecord {
  return {
    id: event.id,
    ruleId: event.ruleId,
    service: event.service,
    severity: event.severity,
    title: event.title,
    evidence: event.evidence,
    entity: event.entity,
    startedAt: Number(event.startedAt),
    lastSeenAt: Number(event.lastSeenAt),
    endedAt: event.endedAt == null ? null : Number(event.endedAt),
    occurrences: event.occurrences,
  };
}

/**
 * 将当前检测到的异常写入历史：
 * - 已存在未结束的同类事件 → 更新 lastSeenAt / 严重级 / 证据
 * - 未结束事件消失超过宽限期 → 标记 endedAt，返回本轮新关闭的已通知严重事件（供发送恢复推送）
 * - 新出现的异常 → 新建事件（按 ruleId + entity + service 查前次关闭事件，避免跨服务串台）
 */
export async function recordNetDashAnomalies(
  anomalies: NetDashAnomaly[],
  now = Date.now(),
): Promise<{ closedNotifiedCritical: AnomalyEventRow[] }> {
  const active = new Map<string, NetDashAnomaly>();
  for (const anomaly of anomalies) {
    active.set(netdashAnomalyEventKey(anomaly.ruleId, anomaly.entity, anomaly.service), anomaly);
  }

  const repo = getRepositories().netdash;
  const openEvents = await repo.listOpenAnomalyEvents();
  const matchedKeys = new Set<string>();
  const closedNotifiedCritical: AnomalyEventRow[] = [];

  for (const event of openEvents) {
    const key = netdashAnomalyEventKey(event.ruleId, event.entity, event.service);
    const anomaly = active.get(key);
    if (anomaly) {
      matchedKeys.add(key);
      const needsUpdate = event.lastSeenAt <= BigInt(now - 60_000)
        || event.severity !== anomaly.severity
        || event.title !== anomaly.title
        || event.evidence !== anomaly.evidence;
      if (needsUpdate) {
        await repo.updateAnomalyEvent(event.id, {
          lastSeenAt: BigInt(now),
          severity: anomaly.severity,
          title: anomaly.title,
          evidence: anomaly.evidence,
        });
      }
    } else if (event.lastSeenAt <= BigInt(now - ANOMALY_DEDUPE_GRACE_MS)) {
      await repo.updateAnomalyEvent(event.id, { endedAt: event.lastSeenAt });
      if (event.severity === 'critical' && event.notifiedAt != null) {
        closedNotifiedCritical.push({ ...event, endedAt: event.lastSeenAt });
      }
    }
  }

  for (const [key, anomaly] of active) {
    if (matchedKeys.has(key)) continue;
    const previous = await repo.findPreviousClosedAnomaly(
      anomaly.ruleId,
      anomaly.entity ?? '',
      anomaly.service,
    );
    await repo.createAnomalyEvent({
      ruleId: anomaly.ruleId,
      service: anomaly.service,
      severity: anomaly.severity,
      title: anomaly.title,
      evidence: anomaly.evidence,
      entity: anomaly.entity ?? '',
      startedAt: BigInt(now),
      lastSeenAt: BigInt(now),
      occurrences: (previous?.occurrences ?? 0) + 1,
    });
  }

  if (now - lastCleanupAt >= ANOMALY_CLEANUP_INTERVAL_MS) {
    lastCleanupAt = now;
    await repo.deleteClosedAnomalyEventsOlderThan(BigInt(now - ANOMALY_RETENTION_MS));
  }

  return { closedNotifiedCritical };
}

/** 查询最近异常事件（默认 30 条，未结束优先、最近发生优先） */
export async function getRecentAnomalyEvents(limit = 30): Promise<NetDashAnomalyEventRecord[]> {
  const events = await getRepositories().netdash.listRecentAnomalyEvents(limit);
  return events.map(toRecord);
}
