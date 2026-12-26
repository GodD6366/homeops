import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { DEMO_LANDING_PATH, isLocalDemoRequest } from '@/app/server/auth/demo.server';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { isSetupComplete } from '@/app/server/auth/setup.server';

export const dynamic = 'force-dynamic';

/** 首页按状态跳转：未初始化 → /setup；未登录 → /login；已登录 → /homepage。 */
export default async function Home() {
  const requestHeaders = await headers();
  if (isLocalDemoRequest(requestHeaders)) redirect(DEMO_LANDING_PATH);
  if (!(await isSetupComplete())) {
    redirect('/setup');
  }
  const ctx = await getSessionAuthContext(requestHeaders);
  if (!ctx.authenticated) {
    redirect('/login');
  }
  redirect('/homepage');
}
