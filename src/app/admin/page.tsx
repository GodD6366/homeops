import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { DEMO_LANDING_PATH, isLocalDemoRequest } from '@/app/server/auth/demo.server';

export const dynamic = 'force-dynamic';

/** 兼容旧书签：管理入口已合并到服务首页右侧面板。 */
export default async function AdminHome() {
  redirect(isLocalDemoRequest(await headers()) ? DEMO_LANDING_PATH : '/homepage');
}
