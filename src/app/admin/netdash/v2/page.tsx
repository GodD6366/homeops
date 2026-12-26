import { requireDashboardAccess } from '@/app/netdash/v2/dashboard-page';

export { metadata } from '@/app/netdash/v2/page';

export default async function OverviewPage() {
  await requireDashboardAccess();
  return null;
}
