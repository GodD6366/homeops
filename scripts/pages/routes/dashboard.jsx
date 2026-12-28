import Dashboard from '@/app/netdash/v2/dashboard';
import { demo } from '../demo';

export default function DashboardRoute() {
  return <Dashboard isOwner canOpenFloorplan={!demo.disabled.has('smartHome')} />;
}
