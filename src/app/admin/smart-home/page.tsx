import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import SmartHome from '@/app/admin/smart-home/view';
import PluginDisabledView from '@/app/components/PluginDisabledView';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isFeatureActive } from '@/app/server/features/gating.server';

export const dynamic = 'force-dynamic';

export default async function SmartHomePage() {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) redirect('/login');
  if (!ctx.isOwner) redirect('/homepage');
  if (!(await isFeatureActive('smartHome'))) return <PluginDisabledView featureKey="smartHome" isOwner />;
  return <SmartHome />;
}
