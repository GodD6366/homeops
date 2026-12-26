import { dashboardHref } from '@/app/server/ai-dashboard.server';
import { redirect } from 'next/navigation';

/** 该模块已拆分为独立站点 ai-dashboard，旧链接重定向过去。 */
export default async function OldAiUsagePage() {
  redirect(await dashboardHref('/'));
}
