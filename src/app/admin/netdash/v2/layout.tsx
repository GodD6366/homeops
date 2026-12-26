import DashboardPage from '@/app/netdash/v2/dashboard-page';

import type { ReactNode } from 'react';

/** 让同一控制台内的页面共用遥测连接和 HomeLab 视图。 */
export default function NetworkLayout({ children }: { children: ReactNode }) {
  return <><DashboardPage />{children}</>;
}
