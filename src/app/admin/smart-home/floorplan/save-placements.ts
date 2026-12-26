'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';

import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureActive } from '@/app/server/features/gating.server';
import { readBasePlan } from '@/app/server/smart-home/floorplan';
import { storePlacements } from '@/app/server/smart-home/placement';

/** 户型编辑仅对所有者开放，分享凭证不能用于写入。 */
export async function savePlacements(input: unknown) {
  try {
    const ctx = await getSessionAuthContext(await headers());
    if (!ctx.authenticated || !ctx.isOwner || !(await isFeatureActive('smartHome'))) return '需要所有者登录并启用智能家居';
    const plan = await readBasePlan();
    if (!plan) return '未找到户型图';
    const message = await storePlacements(plan, input);
    if (!message) revalidatePath('/admin/smart-home/floorplan');
    return message;
  } catch {
    console.error('[floorplan] 保存设备位置失败');
    return '保存失败，请稍后重试';
  }
}
