import { notFound, redirect } from 'next/navigation';

import { isNetworkTool, NETDASH_MODULES } from '@/app/netdash/v2/modules';
import { requireDashboardAccess } from '@/app/netdash/v2/dashboard-page';

interface ModuleProps {
  params: Promise<{ module: string }>;
}

export default async function ModulePage({ params }: ModuleProps) {
  const { module } = await params;
  if (module === 'console') redirect('/admin/netdash/v2');
  if (!Object.hasOwn(NETDASH_MODULES, module) && !isNetworkTool(module)) notFound();
  await requireDashboardAccess(module);
  return null;
}
