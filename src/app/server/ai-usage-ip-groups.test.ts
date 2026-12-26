import assert from 'node:assert/strict';
import test from 'node:test';

import { IP_GROUP_WINDOW_MS, buildAiUsageIpGroups } from '@/app/server/ai-usage-management.server';
import type { AiUsageManagedKey } from '@/app/types/ai-usage-management.type';

const NOW = Date.parse('2026-09-22T12:00:00+08:00');

function managedKey(id: number, lastUsedIp: string | null, lastUsedAt: number | null): AiUsageManagedKey {
  return {
    id,
    name: `Key #${id}`,
    status: 'active',
    currentGroupId: 14,
    homeGroupId: 14,
    homeSaved: true,
    enabled: true,
    state: 'watching',
    message: null,
    updatedAt: null,
    history: [],
    lastUsedIp,
    lastUsedAt,
  };
}

test('IP groups keep only keys used within seven days, grouped and sorted by IP', () => {
  const result = buildAiUsageIpGroups([
    managedKey(1, '1.1.1.1', NOW - 60_000),
    managedKey(2, '1.1.1.1', NOW - 120_000),
    managedKey(3, '2.2.2.2', NOW - 3 * 24 * 60 * 60_000),
    managedKey(4, '3.3.3.3', NOW - IP_GROUP_WINDOW_MS - 1),
    managedKey(5, null, NOW - 60_000),
    managedKey(6, '4.4.4.4', null),
  ], NOW);

  assert.deepEqual(result.groups.map((group) => [group.ip, group.keys.map((key) => key.id)]), [
    ['1.1.1.1', [1, 2]],
    ['2.2.2.2', [3]],
  ]);
  assert.equal(result.groups[0].lastUsedAt, NOW - 60_000);
  assert.equal(result.ignoredKeys, 0);
});

test('IP groups treat the seven-day boundary as inside the window', () => {
  const result = buildAiUsageIpGroups([
    managedKey(1, '5.5.5.5', NOW - IP_GROUP_WINDOW_MS),
  ], NOW);

  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].keys.length, 1);
});

test('IP groups sort same-size IP groups by most recent use', () => {
  const result = buildAiUsageIpGroups([
    managedKey(1, '9.9.9.9', NOW - 5 * 60_000),
    managedKey(2, '8.8.8.8', NOW - 60_000),
  ], NOW);

  assert.deepEqual(result.groups.map((group) => group.ip), ['8.8.8.8', '9.9.9.9']);
});

test('IP groups drop configured IPs, CIDR ranges and exact IPv6 matches', () => {
  const result = buildAiUsageIpGroups([
    managedKey(1, '10.23.42.5', NOW - 1_000),
    managedKey(2, '10.0.1.7', NOW - 2_000),
    managedKey(3, '203.0.113.9', NOW - 3_000),
    managedKey(4, '2001:DB8::1', NOW - 4_000),
    managedKey(5, '198.51.100.7', NOW - 5_000),
  ], NOW, ['10.0.0.0/8', '203.0.113.9', '2001:db8::1']);

  assert.deepEqual(result.groups.map((group) => group.ip), ['198.51.100.7']);
  assert.equal(result.ignoredKeys, 4);
});

test('IP groups ignore expired keys before applying the filter', () => {
  const result = buildAiUsageIpGroups([
    managedKey(1, '10.23.42.5', NOW - IP_GROUP_WINDOW_MS - 1),
  ], NOW, ['10.0.0.0/8']);

  assert.deepEqual(result.groups, []);
  assert.equal(result.ignoredKeys, 0);
});
