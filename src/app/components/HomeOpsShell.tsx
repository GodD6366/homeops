'use client';

import AdminConsoleShell, { type ConsoleTopTab } from '@/app/components/AdminConsoleShell';
import styles from '@/app/components/homeops-shell.module.css';

import type { ReactNode } from 'react';

interface HomeOpsShellProps {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  tabs?: readonly ConsoleTopTab[];
  layout?: 'page' | 'split' | 'bare';
  immersive?: boolean;
  children: ReactNode;
}

export default function HomeOpsShell({ immersive, children, ...props }: HomeOpsShellProps) {
  if (!immersive) return <AdminConsoleShell {...props}>{children}</AdminConsoleShell>;
  return (
    <div className={styles.shell}>
      <main className={`${styles.main} ${styles.mainImmersive}`}>
        <div className={`${styles.content} ${styles.contentImmersive} homeopsTheme`}>{children}</div>
      </main>
    </div>
  );
}
