import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import Dashboard from '@/app/netdash/v2/dashboard';
import { checkPermission, getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { isFeatureActive } from '@/app/server/features/gating.server';
import { readPlanJson } from '@/app/server/smart-home/private-site';

/** 拓扑仍按 AP 地址匹配点位名，完整图纸只在 3D 户型页读取。 */
async function readApAddresses() {
  try {
    const parsed = z.object({ apAddresses: z.record(z.string(), z.string()) }).safeParse(await readPlanJson('floorplan.json'));
    return parsed.data?.apAddresses;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('读取 AP 点位名称失败');
    return undefined;
  }
}

export async function requireDashboardAccess(section?: string) {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) {
    const next = '/admin/netdash/v2' + (section ? '/' + section : '');
    redirect('/login?' + new URLSearchParams({ next }));
  }
  if (!checkPermission(ctx, 'netdash:read').ok) redirect('/homepage');
  if (!(await isFeatureEnabled('netdash'))) redirect('/homepage');
  return ctx;
}

export default async function DashboardPage({ section }: { section?: string }) {
  const ctx = await requireDashboardAccess(section);
  const canOpenFloorplan = ctx.isOwner && await isFeatureActive('smartHome');
  return <Dashboard isOwner={ctx.isOwner} canOpenFloorplan={canOpenFloorplan}
    apAddresses={ctx.isOwner ? await readApAddresses() : undefined} />;
}
