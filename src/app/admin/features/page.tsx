import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import FeaturesManager from '@/app/admin/features-manager';

export const dynamic = 'force-dynamic';

export default async function AdminFeaturesPage() {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) redirect('/login');
  if (!ctx.isOwner) redirect('/homepage');
  return <FeaturesManager />;
}
