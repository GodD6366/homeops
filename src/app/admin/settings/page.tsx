import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import SettingsPageView from '@/app/settings/module-view';

export const dynamic = 'force-dynamic';

export default async function AdminSettingsPage() {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) redirect('/login');
  return <SettingsPageView />;
}
