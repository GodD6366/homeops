import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import HomeDashboard from '@/app/admin/home-dashboard';
import HomeOpsShell from '@/app/components/HomeOpsShell';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { getHomeServiceGroups, getHomeServices, getHomeServiceWidgetOptions } from '@/app/server/home-services.server';

export const dynamic = 'force-dynamic';

export default async function Homepage() {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) {
    redirect('/login');
  }
  const [services, groups] = await Promise.all([getHomeServices(), getHomeServiceGroups()]);

  return (
    <HomeOpsShell
      eyebrow="HOME / LAUNCHPAD"
      title="家庭服务台"
      description={`欢迎回来，${ctx.username} · 服务入口与网络状态集中在这里`}
      immersive
    >
      <HomeDashboard
        initialServices={services}
        serviceGroups={groups}
        widgetOptions={getHomeServiceWidgetOptions()}
        username={ctx.username ?? '已登录用户'}
        isOwner={ctx.isOwner}
      />
    </HomeOpsShell>
  );
}
