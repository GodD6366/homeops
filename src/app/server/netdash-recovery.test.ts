import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyNetDashRecoveryEvidence,
  isWithinNetDashRebootWindow,
  normalizeNetDashRecoveryState,
} from '@/app/server/netdash-recovery.server';
import type { UptimeRobotMonitor } from '@/app/server/netdash-uptimerobot.server';

const downMonitors: UptimeRobotMonitor[] = [
  { id: 1, name: 'api', url: null, status: 'down', uptimeRatio: 99.9 },
  { id: 2, name: 'sub2api', url: null, status: 'down', uptimeRatio: 98.5 },
];

test('重启窗口只包含 Asia/Shanghai 00:00 到 06:59', () => {
  assert.equal(isWithinNetDashRebootWindow(Date.parse('2026-08-17T16:00:00Z'), 0, 7), true);
  assert.equal(isWithinNetDashRebootWindow(Date.parse('2026-08-17T22:59:59Z'), 0, 7), true);
  assert.equal(isWithinNetDashRebootWindow(Date.parse('2026-08-17T23:00:00Z'), 0, 7), false);
});

test('完整的外部、内网、主路由与 DNS 证据（含 CDN/代理场景）判为路由入口故障', () => {
  assert.equal(classifyNetDashRecoveryEvidence({
    monitors: downMonitors,
    minimumDownMonitors: 2,
    localHealth: [
      { target: 'http://127.0.0.1/health', ok: true, status: 200, error: null },
      { target: 'http://10.23.42.12:8888/health', ok: true, status: 200, error: null },
    ],
    routerReachable: true,
    wanIp: '203.0.113.40',
    dns: [{ host: 'code-api.example.com', addresses: ['203.0.113.45'], matchesWan: false, error: null }],
  }), 'router-path-failure');
});

test('单个内网服务故障不会触发路由入口修复', () => {
  assert.equal(classifyNetDashRecoveryEvidence({
    monitors: downMonitors,
    minimumDownMonitors: 2,
    localHealth: [{ target: 'http://10.23.42.12:8888/health', ok: false, status: 503, error: 'HTTP 503' }],
    routerReachable: true,
    wanIp: '203.0.113.40',
    dns: [{ host: 'code-api.example.com', addresses: ['203.0.113.40'], matchesWan: true, error: null }],
  }), 'local-service-failure');
});

test('UptimeRobot 未知状态不会被当作公网入口故障', () => {
  assert.equal(classifyNetDashRecoveryEvidence({
    monitors: downMonitors.map((monitor) => ({ ...monitor, status: 'unknown' })),
    minimumDownMonitors: 2,
    localHealth: [{ target: 'http://127.0.0.1/health', ok: true, status: 200, error: null }],
    routerReachable: true,
    wanIp: '203.0.113.40',
    dns: [{ host: 'code-api.example.com', addresses: ['203.0.113.40'], matchesWan: true, error: null }],
  }), 'monitor-source-unavailable');
});

test('旧版重启动作可兼容为带状态的操作日志', () => {
  const state = normalizeNetDashRecoveryState({
    version: 1,
    updatedAt: 1,
    actions: [{
      id: 'reboot-legacy',
      type: 'ikuai-reboot-schedule',
      createdAt: 100,
      scheduledFor: 200,
      scheduleId: 9,
      reason: 'legacy action',
      error: null,
    }],
  });

  assert.equal(state.actions.length, 1);
  assert.deepEqual(state.actions[0], {
    id: 'reboot-legacy',
    type: 'router-reboot',
    operation: 'router-reboot',
    source: 'automatic',
    actor: 'netdash-recovery',
    status: 'scheduled',
    createdAt: 100,
    completedAt: null,
    scheduledFor: 200,
    scheduleId: 9,
    reason: 'legacy action',
    evidence: [],
    wanIpBefore: '',
    wanIpAfter: null,
    outcome: null,
    error: null,
  });
});

test('网络操作日志保留诊断证据与操作前后 WAN IP', () => {
  const state = normalizeNetDashRecoveryState({
    version: 1,
    updatedAt: 1,
    actions: [{
      id: 'operation-1',
      type: 'manual-operation',
      operation: 'service-restart',
      source: 'manual',
      actor: 'Codex',
      status: 'succeeded',
      createdAt: 100,
      completedAt: 200,
      scheduledFor: null,
      scheduleId: null,
      reason: '部署网络操作日志',
      evidence: ['操作前已写入数据库', 'PM2 readiness 正常'],
      wanIpBefore: '203.0.113.41',
      wanIpAfter: '203.0.113.42',
      outcome: '服务恢复',
      error: null,
    }],
  });

  assert.equal(state.actions[0]?.operation, 'service-restart');
  assert.deepEqual(state.actions[0]?.evidence, ['操作前已写入数据库', 'PM2 readiness 正常']);
  assert.equal(state.actions[0]?.wanIpBefore, '203.0.113.41');
  assert.equal(state.actions[0]?.wanIpAfter, '203.0.113.42');
});
