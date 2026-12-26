import assert from 'node:assert/strict';
import test from 'node:test';

import { netdashAnomalyEventKey } from '@/app/server/netdash-anomaly-history.server';
import {
  filterConfirmablePendingEvents,
  formatNetDashCriticalNotification,
  formatNetDashRecoveryNotification,
} from '@/app/server/netdash-notification.server';
import type { AnomalyEventRow } from '@/app/server/repositories/netdash.repository';

test('formats a single critical NetDash anomaly as a webhook message', () => {
  const message = formatNetDashCriticalNotification([
    {
      service: 'router',
      title: '主路由连接表接近上限',
      evidence: '活跃连接 15,000 / 16,000（93.8%）',
      entity: 'conntrack',
      startedAt: BigInt(new Date('2026-08-10T09:49:39.000Z').getTime()),
    },
  ]);

  assert.equal(message.title, '🚨 [NetDash] 主路由连接表接近上限');
  assert.match(message.content, /发现 1 个严重网络问题/);
  assert.match(message.content, /主路由 · conntrack：主路由连接表接近上限/);
  assert.match(message.content, /2026-08-10 17:49:39/);
});

test('groups multiple critical NetDash anomalies into one webhook message', () => {
  const startedAt = BigInt(new Date('2026-08-10T09:49:39.000Z').getTime());
  const message = formatNetDashCriticalNotification([
    {
      service: 'chinadns',
      title: 'ChinaDNS-NG 进程已停止',
      evidence: '无活跃 PID',
      entity: 'process',
      startedAt,
    },
    {
      service: 'network',
      title: 'OpenAI 访问失败',
      evidence: 'HTTPS 请求失败',
      entity: 'openai',
      startedAt,
    },
  ]);

  assert.equal(message.title, '🚨 [NetDash] 2 个严重网络问题');
  assert.match(message.content, /ChinaDNS-NG · process：ChinaDNS-NG 进程已停止/);
  assert.match(message.content, /网络服务 · openai：OpenAI 访问失败/);
});

test('formats recovery notification for resolved critical anomalies', () => {
  const startedAt = BigInt(new Date('2026-08-10T09:40:00.000Z').getTime());
  const endedAt = BigInt(new Date('2026-08-10T09:55:00.000Z').getTime());
  const message = formatNetDashRecoveryNotification([
    {
      service: 'network',
      title: 'OpenAI 访问失败',
      entity: 'openai',
      startedAt,
      endedAt,
    },
  ]);
  assert.equal(message.title, '✅ [NetDash] 已恢复：OpenAI 访问失败');
  assert.match(message.content, /持续约 15 分钟/);
});

function wanLineEvent(startedAt: number, entity = 'wan1'): AnomalyEventRow {
  return {
    id: 1,
    ruleId: 'wan-line',
    service: 'router',
    severity: 'critical',
    title: `${entity} 线路检测失败`,
    evidence: '检测结果：fail',
    entity,
    startedAt: BigInt(startedAt),
    lastSeenAt: BigInt(startedAt),
    endedAt: null,
    occurrences: 1,
    notificationAttemptedAt: null,
    notifiedAt: null,
  };
}

const NOW = new Date('2026-08-30T08:00:00.000Z').getTime();
const MINUTE = 60_000;

test('wan line failure younger than 5 minutes is not pushed even when still active', () => {
  const event = wanLineEvent(NOW - 30_000);
  const active = new Set([netdashAnomalyEventKey(event.ruleId, event.entity, event.service)]);
  const confirmable = filterConfirmablePendingEvents([event], NOW, active);
  assert.deepEqual(confirmable, []);
});

test('wan line failure lasting at least 5 minutes and still active is pushed', () => {
  const event = wanLineEvent(NOW - 6 * MINUTE);
  const active = new Set([netdashAnomalyEventKey(event.ruleId, event.entity, event.service)]);
  const confirmable = filterConfirmablePendingEvents([event], NOW, active);
  assert.deepEqual(confirmable, [event]);
});

test('non-wan-line critical events are pushed immediately regardless of active keys', () => {
  const event: AnomalyEventRow = {
    id: 2,
    ruleId: 'router-load',
    service: 'router',
    severity: 'critical',
    title: '主路由 CPU 负载过高',
    evidence: '96%',
    entity: 'cpu',
    startedAt: BigInt(NOW - 30_000),
    lastSeenAt: BigInt(NOW - 30_000),
    endedAt: null,
    occurrences: 1,
    notificationAttemptedAt: null,
    notifiedAt: null,
  };
  const confirmable = filterConfirmablePendingEvents([event], NOW, new Set());
  assert.deepEqual(confirmable, [event]);
});
