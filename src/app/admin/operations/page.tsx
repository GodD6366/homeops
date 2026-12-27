import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import OperationsView from '@/app/admin/operations/view';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { getNetDashRecoveryStatus } from '@/app/server/netdash-recovery.server';

/** 操作记录与自动恢复共用持久化历史，查看时不触发主动探测。 */
export default async function OperationsPage() {
  const auth = await getSessionAuthContext(await headers());
  if (!auth.authenticated) redirect('/login');
  if (!auth.isOwner || !(await isFeatureEnabled('netdash'))) redirect('/homepage');
  const history = await getNetDashRecoveryStatus().catch((error) => {
    console.error('读取网络操作记录失败', error);
    return null;
  });
  const rows = history?.state.actions.slice().sort((a, b) => b.createdAt - a.createdAt);

  return <OperationsView rows={rows} />;
}
