import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import TokensManager from '@/app/admin/tokens-manager';

export const dynamic = 'force-dynamic';

export default async function AdminTokensPage() {
  const ctx = await getSessionAuthContext(await headers());
  if (!ctx.authenticated) redirect('/login');
  return <TokensManager />;
}
