import assert from 'node:assert/strict';
import test from 'node:test';

import { homeChangeHint, planHomeUpdate } from '@/app/ai-usage/home-policy';
import { resolveHomeVehicle } from '@/app/server/ai-usage-management.server';
import type { AiUsageVehicle } from '@/app/types/ai-usage-management.type';

function vehicle(patch: Partial<AiUsageVehicle> & Pick<AiUsageVehicle, 'groupId' | 'accountId' | 'name' | 'poolId'>): AiUsageVehicle {
  return {
    platform: 'openai', available: true, automaticEligible: true, poolName: patch.poolId ? '家庭' : null,
    reason: null, remaining: 80, resetsAt: 1_800_000_000_000, observedAt: 1_700_000_000_000,
    ...patch,
  };
}

test('确认原车时清掉回车基准，并写明 Key 就在这辆车上', () => {
  const plan = planHomeUpdate({
    enabled: true, homeChanged: true, firstSave: false, onHome: true, samePool: true,
    homeName: '示例甲车', waitingReason: null, previousResetAt: 1_700_000_000_000, nextResetAt: 1_800_000_000_000,
  });
  assert.equal(plan.homeResetAt, null);
  assert.equal(plan.state, 'watching');
  assert.match(plan.message, /原车已保存为「示例甲车」/);
  assert.match(plan.message, /自动借车已开启/);
});

test('改到同池其他车时记下新原车的周窗口，不立刻当成已回车', () => {
  const plan = planHomeUpdate({
    enabled: true, homeChanged: true, firstSave: false, onHome: false, samePool: true,
    homeName: '示例乙车', waitingReason: null, previousResetAt: 1_600_000_000_000, nextResetAt: 1_800_000_000_000,
  });
  assert.equal(plan.homeResetAt, 1_800_000_000_000);
  assert.equal(plan.state, 'watching');
  assert.match(plan.message, /仍留在当前车/);
  assert.match(plan.message, /周额度重置后自动回去/);
});

test('原车没变时继续沿用原来的回车基准', () => {
  const plan = planHomeUpdate({
    enabled: false, homeChanged: false, firstSave: false, onHome: false, samePool: true,
    homeName: '示例乙车', waitingReason: null, previousResetAt: 1_600_000_000_000, nextResetAt: 1_900_000_000_000,
  });
  assert.equal(plan.homeResetAt, 1_600_000_000_000);
  assert.equal(plan.state, 'returning');
  assert.equal(plan.message, '自动借车已关闭');
});

test('改到另一个共享池时标记为尽快归回', () => {
  const plan = planHomeUpdate({
    enabled: true, homeChanged: true, firstSave: false, onHome: false, samePool: false,
    homeName: '示例丙车', waitingReason: null, previousResetAt: null, nextResetAt: 1_800_000_000_000,
  });
  assert.equal(plan.state, 'locked');
  assert.match(plan.message, /不在同一共享池/);
  assert.match(plan.message, /尽快归回/);
});

test('第一次确认当前车会写明原车已确认', () => {
  const plan = planHomeUpdate({
    enabled: false, homeChanged: false, firstSave: true, onHome: true, samePool: true,
    homeName: '示例甲车', waitingReason: null, previousResetAt: null, nextResetAt: 1_800_000_000_000,
  });
  assert.match(plan.message, /原车已确认为「示例甲车」/);
  assert.equal(plan.state, 'idle');
});

test('未保存和改选时的说明跟回车方式一致', () => {
  assert.match(homeChangeHint({ saved: false, dirty: false, homeName: '示例甲车', onHome: true, samePool: true, homeInPool: true }), /尚未保存/);
  assert.match(homeChangeHint({ saved: true, dirty: true, homeName: '示例乙车', onHome: false, samePool: true, homeInPool: true }), /周额度重置/);
  assert.match(homeChangeHint({ saved: true, dirty: true, homeName: '示例丁车', onHome: false, samePool: false, homeInPool: false }), /自动借车关闭/);
});

test('原车分组还在、监控账号变了时仍认这辆车', () => {
  const cars = [
    vehicle({ groupId: 11, accountId: 20, name: '示例乙车', poolId: 'home' }),
    vehicle({ groupId: 12, accountId: 24, name: '示例丙车', poolId: 'work' }),
  ];
  const resolved = resolveHomeVehicle(11, 14, cars);
  assert.equal(resolved.home?.accountId, 20);
  assert.equal(resolved.accountChanged, true);
  assert.equal(resolveHomeVehicle(11, 20, cars).accountChanged, false);
  assert.equal(resolveHomeVehicle(99, 14, cars).home, null);
});
