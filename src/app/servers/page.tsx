import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import HomeOpsShell from '@/app/components/HomeOpsShell';
import ServersView from '@/app/servers/servers-view';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import {
  getHomeServiceGroups,
  getHomeServices,
  HOME_WIDGET_OPTIONS,
  isBuiltInHomeService,
} from '@/app/server/home-services.server';

export const dynamic = 'force-dynamic';

/** 首页与布局：按主机汇总全部服务，管理首页分组与入口。 */
export default async function ServersPage({
  searchParams,
}: {
  searchParams: Promise<{ groups?: string | string[] }>;
}) {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) {
    redirect('/login');
  }

  const [services, groups] = await Promise.all([getHomeServices(), getHomeServiceGroups()]);
  const canEdit = ctx.isOwner || ctx.scopes.includes('*') || ctx.scopes.includes('admin:settings');
  const { groups: groupsParam } = await searchParams;
  const openGroups = groupsParam === '1' || groupsParam === 'true';

  return (
    <HomeOpsShell
      eyebrow="HOME / LAYOUT"
      title="首页与布局"
      description="按主机查看全部服务，管理首页分组与入口"
    >
      <ServersView
        initialServices={services}
        builtInIds={services.filter((card) => isBuiltInHomeService(card.id)).map((card) => card.id)}
        initialGroups={groups}
        initialOpenGroups={openGroups}
        widgets={HOME_WIDGET_OPTIONS}
        canEdit={canEdit}
      />
    </HomeOpsShell>
  );
}
