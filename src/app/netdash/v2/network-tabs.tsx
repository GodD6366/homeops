'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import { getNetworkGroup } from '@/app/netdash/v2/modules';

import type { ReactNode } from 'react';

interface NetworkTabsProps {
  section: string;
  actions?: ReactNode;
  className?: string;
}

export default function NetworkTabs({ section, actions, className }: NetworkTabsProps) {
  const searchParams = useSearchParams();
  const group = getNetworkGroup(section);
  if (!group) return null;
  const activeId = section === 'proxy' ? (searchParams.get('tab') || 'overview') : section;
  return (
    <header className={`u5-topbar px-4 ${className ?? ''}`}>
      <nav
        className="flex min-w-0 items-center gap-5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        aria-label={group.label + '子菜单'}
      >
        {group.tabs.map((tab) => {
          const active = tab.id === activeId;
          return (
            <Link
              key={tab.id}
              prefetch={false}
              href={tab.href}
              aria-label={tab.label}
              aria-current={active ? 'page' : undefined}
              className={`u5-top-tab ${active ? 'on' : ''}`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
    </header>
  );
}
