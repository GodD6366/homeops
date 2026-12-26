import assert from 'node:assert/strict';
import test from 'node:test';

import {
  normalizeDeviceOwnersConfig,
  validateDeviceOwnersInput,
} from '@/app/server/netdash-device-owners.server';

test('validateDeviceOwnersInput 校验成员姓名、去重、颜色与 MAC 规范化', () => {
  const valid = validateDeviceOwnersInput(
    {
      people: [
        { id: 'dad', name: '  爸爸  ', color: 'blue', order: 1 },
        { id: 'mom', name: '妈妈', color: 'rose', order: 0 },
        { name: '小孩' },
      ],
      assignments: {
        'aa-bb-cc-dd-ee-ff': 'dad',
        '11:22:33:44:55:66': 'mom',
        '77:88:99:aa:bb:cc': 'removed-person',
        'ff:ee:dd:cc:bb:aa': '',
      },
    },
    1700000000000,
  );

  assert.equal(valid.ok, true);
  if (!valid.ok) return;

  assert.equal(valid.data.people.length, 3);
  assert.equal(valid.data.people[0].id, 'mom');
  assert.equal(valid.data.people[0].order, 0);
  assert.equal(valid.data.people[1].id, 'dad');
  assert.equal(valid.data.people[1].name, '爸爸');
  assert.equal(valid.data.people[1].order, 1);
  assert.equal(valid.data.people[2].name, '小孩');
  assert.ok(valid.data.people[2].id.startsWith('p_'));
  assert.deepEqual(valid.data.assignments, {
    'AA:BB:CC:DD:EE:FF': 'dad',
    '11:22:33:44:55:66': 'mom',
  });
  assert.equal(valid.data.updatedAt, 1700000000000);
});

test('validateDeviceOwnersInput 拒绝非法载荷、空名、重名、非法颜色和非法 MAC', () => {
  const invalidCases: unknown[] = [
    null,
    [],
    {},
    { people: [{ id: 'a', name: '   ', color: 'blue' }] },
    { people: [{ id: 'a', name: 'a'.repeat(33), color: 'blue' }] },
    { people: [{ id: 'a', name: '爸爸' }, { id: 'b', name: ' 爸爸 ' }] },
    { people: [{ id: 'a', name: '爸爸' }, { id: 'a', name: '妈妈' }] },
    { people: [{ id: 'bad id!', name: '爸爸' }] },
    { people: [{ id: 'a', name: '爸爸', color: 'red;position:fixed' }] },
    { people: [{ id: 'a', name: '爸爸' }], assignments: { 'not-a-mac': 'a' } },
    { people: [{ id: 'a', name: '爸爸' }], assignments: [] },
  ];

  for (const payload of invalidCases) {
    const result = validateDeviceOwnersInput(payload);
    assert.equal(result.ok, false, `预期拒绝非法载荷: ${JSON.stringify(payload)}`);
  }
});

test('normalizeDeviceOwnersConfig 容错恢复损坏的历史数据并清理悬空映射', () => {
  const normalized = normalizeDeviceOwnersConfig({
    people: [
      { id: 'u1', name: 'Alice', color: 'unknown-color', order: 2 },
      { id: 'u2', name: 'alice', color: 'emerald', order: 1 },
      { id: 'bad id', name: 'Bob', color: 'amber', order: 0 },
      { id: 'empty', name: '   ' },
    ],
    assignments: {
      'aa-bb-cc-dd-ee-01': 'u1',
      'aa-bb-cc-dd-ee-02': 'missing',
      invalid: 'u1',
    },
    updatedAt: 123456,
  });

  assert.equal(normalized.people.length, 2);
  assert.equal(normalized.people[0].name, 'Bob');
  assert.equal(normalized.people[0].color, 'amber');
  assert.equal(normalized.people[1].name, 'Alice');
  assert.equal(normalized.people[1].color, 'blue');
  assert.deepEqual(normalized.assignments, {
    'AA:BB:CC:DD:EE:01': 'u1',
  });
  assert.equal(normalized.updatedAt, 123456);
});
