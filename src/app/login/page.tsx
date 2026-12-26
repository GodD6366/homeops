import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { pocketIdConfig } from '@/app/server/auth/pocket-id.server';
import { DEMO_LANDING_PATH, isLocalDemoRequest } from '@/app/server/auth/demo.server';
import { isSetupComplete } from '@/app/server/auth/setup.server';
import LoginForm from '@/app/login/login-form';

export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; pocketId?: string }> }) {
  if (isLocalDemoRequest(await headers())) redirect(DEMO_LANDING_PATH);
  if (!(await isSetupComplete())) {
    redirect('/setup');
  }
  const next = (await searchParams).next;
  // 仅接受同源站内绝对路径，拒绝协议相对地址、反斜杠和控制字符。
  let destination = '/homepage';
  if (typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') && !/[\\\x00-\x20]/.test(next)) {
    try {
      const url = new URL(next, 'https://local.invalid');
      if (url.origin === 'https://local.invalid' && !['/login', '/setup'].includes(url.pathname)) destination = `${url.pathname}${url.search}${url.hash}`;
    } catch { /* 无效返回地址使用默认首页。 */ }
  }
  return <LoginForm destination={destination} pocketIdEnabled={Boolean(pocketIdConfig())}
    pocketIdFailed={(await searchParams).pocketId === 'failed'} />;
}
