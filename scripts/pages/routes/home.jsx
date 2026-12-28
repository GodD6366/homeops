import HomeOpsShell from '@/app/components/HomeOpsShell';
import HomeDashboard from '@/app/admin/home-dashboard';
import { demo } from '../demo';

export default function HomeRoute() {
  const { fixture } = demo;
  return (
    <HomeOpsShell immersive>
      <HomeDashboard
        initialServices={fixture.services}
        serviceGroups={fixture.groups}
        widgetOptions={fixture.widgetOptions}
        username="演示用户"
        isOwner
      />
    </HomeOpsShell>
  );
}
