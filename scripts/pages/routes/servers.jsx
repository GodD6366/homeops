import HomeOpsShell from '@/app/components/HomeOpsShell';
import ServersView from '@/app/servers/servers-view';
import { demo } from '../demo';

export default function ServersRoute({ params }) {
  const { fixture } = demo;
  return (
    <HomeOpsShell
      eyebrow="HOME / LAYOUT"
      title="首页与布局"
      description="按主机查看全部服务，管理首页分组与入口"
    >
      <ServersView
        initialServices={fixture.services}
        builtInIds={fixture.builtInIds}
        initialGroups={fixture.groups}
        initialOpenGroups={params.get('groups') === '1'}
        widgets={fixture.widgets}
        canEdit
      />
    </HomeOpsShell>
  );
}
