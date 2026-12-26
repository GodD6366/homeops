import { z } from 'zod';

import { getRepositories } from '@/app/server/repositories';

import { zoneAt } from '@/app/utils/placement-zone';

import type { HomePlan } from '@/app/server/smart-home/floorplan';

export const PLACEMENTS_KEY = 'smart-home:floorplan-placements:v1';
const pose = z.strictObject({
  x: z.int().nonnegative(), z: z.int().nonnegative(),
  base: z.int().min(0).max(2620), yaw: z.int().min(-360).max(360),
});
const id = z.string().min(1).max(160);
export const placementOverrides = z.array(pose.extend({ id, model: z.string() })).max(500);
const edits = z.array(z.strictObject({ id, before: pose, after: pose })).min(1).max(500);
export type DevicePose = z.infer<typeof pose>;

function same(a: DevicePose, b: DevicePose) {
  return a.x === b.x && a.z === b.z && a.base === b.base && a.yaw === b.yaw;
}

/** 手动调整在施工图校准之后应用，原始图纸、布线和设备绑定保持不变。 */
export async function applyPlacements(plan: HomePlan): Promise<HomePlan> {
  const value = await getRepositories().appConfig.getJson(PLACEMENTS_KEY);
  if (!value) return plan;
  const saved = new Map(placementOverrides.parse(value).map(p => [p.id, p]));
  const items = plan.items.map(item => {
    const p = saved.get(item.id);
    if (!item.name || !p || p.model !== item.model || p.x > plan.widthMm || p.z > plan.heightMm) return item;
    return { ...item, ...p, zone: zoneAt(plan, item, p) };
  });
  return { ...plan, items };
}

/** 只提交本次改动，按设备核对编辑前的值，防止覆盖另一窗口已保存的调整。 */
export async function storePlacements(plan: HomePlan, input: unknown) {
  const parsed = edits.safeParse(input);
  if (!parsed.success) return '位置或角度格式不正确';
  const repo = getRepositories().appConfig;
  const row = await repo.getVersionedJson(PLACEMENTS_KEY);
  const saved = new Map(placementOverrides.parse(row?.value ?? []).map(p => [p.id, p]));
  const devices = new Map(plan.items.filter(item => item.name).map(item => [item.id, item]));
  for (const { id, before, after } of parsed.data) {
    const item = devices.get(id);
    if (!item || after.x > plan.widthMm || after.z > plan.heightMm) return '设备不存在或坐标超出图纸范围';
    const last = saved.get(id);
    if (!same(last?.model === item.model ? last : item, before)) return '该设备的位置已更新，请刷新后再编辑';
    if (same(item, after)) saved.delete(id);
    else saved.set(id, { ...after, id, model: item.model });
  }
  const value = [...saved.values()].filter(p => devices.get(p.id)?.model === p.model);
  if (row) {
    if (!await repo.replaceJsonIfCurrent(PLACEMENTS_KEY, row.updatedAt, value)) return '户型已更新，请刷新后再编辑';
  } else {
    await repo.upsertJson(PLACEMENTS_KEY, value);
  }
  return '';
}
