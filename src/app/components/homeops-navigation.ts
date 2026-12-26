'use client';

import {
  Activity, ArchiveRestore, Bot, Boxes, Cable, ChartNoAxesCombined, ClipboardList, Cpu,
  Box, Gauge, Globe2, House, HardDrive, History, KeyRound, Keyboard, Laptop, LayoutDashboard,
  Lightbulb, MonitorSmartphone, Network, PanelsTopLeft, Puzzle, Route, Router,
  Server, Settings2, Webhook,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { PLUGIN_NAVIGATION_ITEMS } from '@/plugins/manifests';
import { NETDASH_MODULES, NETWORK_GROUPS, NETWORK_TOOLS } from '@/app/netdash/v2/modules';

import type { LucideIcon } from 'lucide-react';
import type { FeatureKey } from '@/app/server/features/manifest';

export interface MenuItem {
  label: string;
  href: string;
  icon: LucideIcon;
  feature?: FeatureKey;
  tabs?: readonly { label: string; href: string }[];
}

interface MenuGroup {
  id: string;
  label: string;
  meta: string;
  items: MenuItem[];
}

interface NavigationAccess {
  isOwner: boolean;
  modules: FeatureKey[];
}

const MODULES = { ...NETDASH_MODULES, ...NETWORK_TOOLS };
const NETWORK_ICONS = { dns: Globe2, proxy: ChartNoAxesCombined };

function network(id: keyof typeof MODULES, icon: LucideIcon): MenuItem {
  return {
    label: MODULES[id], icon, feature: 'netdash',
    href: '/admin/netdash/v2' + (id === 'overview' ? '' : '/' + id),
  };
}

const PLUGIN_ICONS: Record<string, LucideIcon> = { keyboard: Keyboard, lightbulb: Lightbulb, activity: Activity, webhook: Webhook };

export const GROUPS: MenuGroup[] = [
  {
    id: 'infra', label: '基础设施', meta: 'INFRA',
    items: [
      network('overview', LayoutDashboard), network('topology', Network),
      network('clients', Laptop), network('hardware', Cpu), network('servers', Server),
      network('docker', Boxes), network('drive', HardDrive), network('speed', Gauge),
    ],
  },
  {
    id: 'network', label: '网络管理', meta: 'NETWORK',
    items: [
      network('settings', Router),
      ...NETWORK_GROUPS.map(({ id, label, tabs }): MenuItem => ({
        label, tabs, href: tabs[0].href, feature: 'netdash', icon: NETWORK_ICONS[id],
      })),
      network('policy', Cable), network('devices', MonitorSmartphone),
      network('trace', Route), network('timeline', History),
    ],
  },
  {
    id: 'living', label: '家庭生活', meta: 'HOME',
    items: [
      { href: '/admin/smart-home', label: '家庭概览', icon: House, feature: 'smartHome' },
      { href: '/admin/smart-home/floorplan', label: '3D户型图', icon: Box, feature: 'smartHome' },
    ],
  },
  {
    id: 'plugins', label: '插件', meta: 'PLUGINS',
    items: PLUGIN_NAVIGATION_ITEMS.map(({ label, href, icon, feature }) => ({
      label, href, feature, icon: PLUGIN_ICONS[icon] ?? Puzzle,
    })),
  },
  {
    id: 'system', label: '系统管理', meta: 'SYSTEM',
    items: [
      { href: '/servers?groups=1', label: '首页与布局', icon: PanelsTopLeft },
      { href: '/admin/settings', label: '系统配置', icon: Settings2 },
      { href: '/admin/features', label: '模块与插件管理', icon: Puzzle },
      { href: '/agent', label: 'MCP 接入', icon: Bot },
      { href: '/admin/security/tokens', label: 'API 凭据', icon: KeyRound },
      { href: '/admin/backups', label: '备份与恢复', icon: ArchiveRestore, feature: 'backup' },
      { href: '/admin/operations', label: '操作日志', icon: ClipboardList, feature: 'netdash' },
    ],
  },
];

/** 首页管理面板与全站抽屉共用入口和显隐规则，权限仍由各页面及 API 独立校验。 */
export function useHomeOpsNavigation(isOwner?: boolean): MenuGroup[] {
  const [access, setAccess] = useState<NavigationAccess>();
  useEffect(() => {
    let controller: AbortController | undefined;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const response = await fetch('/api/home/navigation', { signal, cache: 'no-store' });
        if (signal.aborted) return;
        if (!response.ok) {
          setAccess(undefined);
          return;
        }
        const result: { data: NavigationAccess } = await response.json();
        if (!signal.aborted) setAccess(result.data);
      } catch (error) {
        if (!signal.aborted) console.error('读取菜单权限失败', error);
      }
    }
    void refresh();
    window.addEventListener('homeops:modules-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      controller?.abort();
      window.removeEventListener('homeops:modules-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return useMemo(() => {
    if (!(isOwner ?? access?.isOwner)) return [];
    return GROUPS.map(group => ({
      ...group, items: group.items.filter(item => !item.feature || access?.modules.includes(item.feature)),
    })).filter(group => group.items.length > 0);
  }, [access, isOwner]);
}
