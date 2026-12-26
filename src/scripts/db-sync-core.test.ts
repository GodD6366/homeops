import assert from 'node:assert/strict';
import test from 'node:test';

import { diffRowsById, hashRows, stableSerialize, SYNC_TABLES } from '@/scripts/db-sync-core';

test('同步清单覆盖两个 Prisma schema 中的全部模型', () => {
  const expectedTables = [
    'instance_owners', 'User', 'Session', 'Account', 'Verification', 'api_tokens',
    'recovery_codes', 'webhook_clients', 'ai_config', 'webhook_records',
    'webhook_configs', 'awtrix_rules', 'awtrix_market_rules',
    'netdash_configs', 'netdash_devices', 'netdash_device_aliases', 'netdash_metric_samples',
    'netdash_anomaly_events', 'netdash_service_probes', 'app_configs',
    'ai_usage_key_policies', 'ai_usage_daily_stats', 'ai_usage_hourly_stats',
    'ai_usage_platform_daily_stats', 'ai_usage_account_daily_stats', 'ai_usage_model_daily_stats',
  ].sort();
  assert.deepEqual(SYNC_TABLES.map(({ table }) => table).sort(), expectedTables);
});

test('稳定序列化不受对象键顺序影响并保留特殊类型', () => {
  const left = { z: BigInt(1), a: { y: Buffer.from('x'), x: new Date('2026-01-02T03:04:05.000Z') } };
  const right = { a: { x: new Date('2026-01-02T03:04:05.000Z'), y: Buffer.from('x') }, z: BigInt(1) };
  assert.equal(stableSerialize(left), stableSerialize(right));
  assert.match(stableSerialize(left), /bigint/);
  assert.match(stableSerialize(left), /buffer/);
  assert.match(stableSerialize(left), /date/);
});

test('行哈希不受查询返回顺序影响', () => {
  const rows = [{ id: 2, value: 'b' }, { id: 1, value: 'a' }];
  assert.equal(hashRows(rows), hashRows([...rows].reverse()));
  assert.notEqual(hashRows(rows), hashRows([{ id: 1, value: 'changed' }, rows[0]]));
});

test('追加型大表只创建新增和变化行并删除目标多余行', () => {
  const source = [{ id: 1, value: 'same' }, { id: 2, value: 'changed' }, { id: 4, value: 'new' }];
  const target = [{ id: 1, value: 'same' }, { id: 2, value: 'old' }, { id: 3, value: 'removed' }];
  const diff = diffRowsById('samples', source, target);
  assert.deepEqual(diff.deleteIds.sort(), [2, 3]);
  assert.deepEqual(diff.createRows, [source[1], source[2]]);
});
