import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { getSessionAuthContext } from '@/app/server/auth/guard.server';

interface RouteTracePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstParam(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

/** 旧独立路由兼容跳转新版 HomeLab 链路分析，仅透传只读深链参数。 */
export default async function RouteTracePage({ searchParams }: RouteTracePageProps) {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) redirect('/login');
  if (!ctx.isOwner) redirect('/admin/netdash/v2');

  const params = await searchParams;
  const query = new URLSearchParams();
  const domain = firstParam(params.domain);
  const ip = firstParam(params.ip);
  if (domain) query.set('domain', domain);
  if (ip) query.set('ip', ip);

  redirect('/admin/netdash/v2/trace' + (query.size ? '?' + query.toString() : ''));
}
