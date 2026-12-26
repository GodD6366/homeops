import assert from 'node:assert/strict';
import test from 'node:test';

import { detectNetDashAnomalies, isDynamicSpike } from '@/app/server/netdash-anomaly.server';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

test('dynamic spike requires enough history', () => {
  assert.equal(isDynamicSpike([1, 1, 1, 20]), false);
});

test('dynamic spike detects a latest-point deviation', () => {
  assert.equal(isDynamicSpike([10, 11, 9, 10, 10, 11, 9, 10, 10, 11, 9, 80]), true);
});

test('source failures remain isolated and respect disabled flags', () => {
  const anomalies = detectNetDashAnomalies({
    xiaomi: { ok: false, data: null, error: 'router timeout' },
    nikki: { ok: false, disabled: true, data: null, error: null },
    chinadns: { ok: false, data: null, error: 'chinadns timeout' },
    adguard: { ok: false, data: null, error: 'dns timeout' },
    serviceTests: { ok: false, data: null, error: 'probe timeout' },
    now: 1000,
  });
  assert.equal(anomalies.length, 4);
  assert.ok(anomalies.every((item) => item.severity === 'critical'));
  assert.deepEqual(
    new Set(anomalies.map((item) => item.service)),
    new Set(['router', 'chinadns', 'adguard', 'network']),
  );
});

test('configured rule severity overrides the automatically detected severity', () => {
  const anomalies = detectNetDashAnomalies({
    xiaomi: { ok: false, data: null, error: 'router timeout' },
    adguard: { ok: false, data: null, error: 'dns timeout' },
    serviceTests: { ok: false, data: null, error: 'probe timeout' },
    now: 1000,
  }, { 'source-health': 'warning' });

  assert.ok(anomalies.every((item) => item.severity === 'warning'));
});

test('router high load, conntrack pressure, and chinadns stop are detected', () => {
  const router: XiaomiRouterDashboard = {
    hardware: 'OpenWrt',
    firmware: '25.12',
    authentication: 'SHA-256',
    updatedAt: 1000,
    history: [],
    wanHistory: [],
    devices: [],
    metrics: {
      connectionCount: 15_000,
      connectionLimit: 16_000,
      uptimeSeconds: 3600,
      temperature: null,
      cpuLoad: 96,
      memoryUsage: 0.91,
      onlineDevices: 20,
      uploadBytesPerSecond: 1000,
      downloadBytesPerSecond: 2000,
      uploadedBytes: 1000,
      downloadedBytes: 2000,
    },
  };
  const anomalies = detectNetDashAnomalies({
    xiaomi: { ok: true, data: router, error: null },
    chinadns: {
      ok: true,
      data: {
        running: false,
        pid: null,
        version: '2025',
        listen: '127.0.0.1:15355',
        defaultTag: 'chn',
        chinaDns: [],
        trustDns: [],
        gfwlistFile: '',
        gfwlistCount: 0,
        timeoutSec: 2,
        cache: 4096,
        cacheStale: 3600,
      },
      error: null,
    },
    adguard: { ok: false, disabled: true, data: null, error: null },
    serviceTests: { ok: true, data: { intervalMs: 1800000, updatedAt: 1000, services: [] }, error: null },
    now: 1000,
  });

  assert.ok(anomalies.some((a) => a.id === 'router-cpu-high' && a.severity === 'critical'));
  assert.ok(anomalies.some((a) => a.id === 'router-memory-high' && a.severity === 'warning'));
  assert.ok(anomalies.some((a) => a.id === 'router-conntrack-high' && a.severity === 'critical'));
  assert.ok(anomalies.some((a) => a.id === 'chinadns-stopped' && a.severity === 'critical'));
});
