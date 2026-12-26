import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { checkPermission, getSessionAuthContext } from '@/app/server/auth/guard.server';

export const dynamic = 'force-dynamic';

type SearchParamRecord = Record<string, string | string[] | undefined>;

interface DashboardPageProps {
  searchParams: Promise<SearchParamRecord>;
}

function firstParam(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

function resolveV2BookmarkTarget(params: SearchParamRecord): string {
  const view = firstParam(params.view);
  if (view === 'devices') {
    const ip = firstParam(params.ip);
    return ip ? `/admin/netdash/v2/devices?${new URLSearchParams({ ip }).toString()}` : '/admin/netdash/v2/devices';
  }
  if (view === 'trace') {
    const query = new URLSearchParams();
    const domain = firstParam(params.domain);
    const ip = firstParam(params.ip);
    if (domain) query.set('domain', domain);
    if (ip) query.set('ip', ip);
    return query.size ? `/admin/netdash/v2/trace?${query.toString()}` : '/admin/netdash/v2/trace';
  }
  return '/admin/netdash/v2';
}

/** 经典版 NetDash 已退役：统一按权限校验后重定向到 V2 对应模块，兼容旧书签参数。 */
export default async function AdminNetDashPage({ searchParams }: DashboardPageProps) {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) redirect('/login');
  if (!checkPermission(ctx, 'netdash:read').ok) redirect('/homepage');
  const params = await searchParams;
  redirect(resolveV2BookmarkTarget(params));
}
