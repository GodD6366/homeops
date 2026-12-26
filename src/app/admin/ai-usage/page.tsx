import { isDemoHome } from '@/app/server/smart-home/private-site';
import { headers } from 'next/headers';
import AiUsagePage from '@/app/ai-usage/ai-usage-view';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureActive } from '@/app/server/features/gating.server';
import { dashboardHref } from '@/app/server/ai-dashboard.server';
import { redirect } from 'next/navigation';

/** 该模块已拆分为独立站点 ai-dashboard，旧后台链接重定向过去。 */
export default async function AdminAiUsagePage({ searchParams }: { searchParams: Promise<{ account?: string | string[] }> }) {
  const raw = (await searchParams).account;
  const account = Array.isArray(raw) ? raw[0] : raw;
  if (isDemoHome()) {
    const ctx = await getSessionAuthContext(await headers());
    if (!ctx.authenticated) redirect('/login');
    if (!ctx.isOwner || !(await isFeatureActive('aiUsage'))) redirect('/homepage');
    return <AiUsagePage initialAccountParam={account} />;
  }
  redirect(await dashboardHref(`/admin/ai-usage${account ? `?account=${encodeURIComponent(account)}` : ''}`));
}
