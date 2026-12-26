'use client';

import { RefreshCw } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';

import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import { useTheme } from '@/app/components/ThemeProvider';
import { getNetworkGroup, NETWORK_TOOLS } from '@/app/netdash/v2/modules';
import NetworkTabs from '@/app/netdash/v2/network-tabs';
import s from '@/app/netdash/v2/network-tools.module.css';

import type { NetworkTool } from '@/app/netdash/v2/modules';
import type { NetDashResponse } from '@/app/server/netdash-dashboard.server';

const Trace = dynamic(() => import('@/app/admin/netdash/route-trace/trace'), {
  ssr: false, loading: () => <ConsoleLoading variant="list" label="正在加载链路分析" />,
});
const DeviceExplorer = dynamic(() => import('@/app/netdash/flow-explorer'), {
  ssr: false, loading: () => <ConsoleLoading variant="list" label="正在加载设备访问记录" />,
});
const BASE = '/admin/netdash/v2';
const Infrastructure = dynamic(() => import('@/app/netdash/v2/infrastructure'), {
  ssr: false, loading: () => <ConsoleLoading variant="cards" label="正在读取主机指标" />,
});
const Clash = dynamic(() => import('@/app/netdash/v2/clash'), {
  ssr: false, loading: () => <ConsoleLoading variant="overview" label="正在连接 Nikki 与 Mihomo" />,
});
const DnsSettings = dynamic(() => import('@/app/netdash/v2/dns-settings'), {
  ssr: false, loading: () => <ConsoleLoading variant="settings" label="正在加载 DNS 配置" />,
});

type Sample = NetDashResponse & { canEdit: boolean };
interface Props {
  section: NetworkTool;
  isOwner: boolean;
  data?: Sample;
  error: string;
  refresh: () => void;
}

function traceUrl(domain: string, ip = '') {
  return BASE + '/trace?' + new URLSearchParams(ip ? { domain, ip } : { domain });
}

function deviceUrl(ip: string) {
  return BASE + '/devices?' + new URLSearchParams({ ip });
}

async function renameDevice(deviceKey: string, name: string) {
  const res = await fetch('/api/netdash/actions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service: 'netdash', action: 'rename-device', deviceKey, name }),
  });
  const result: { success?: boolean; data?: { message?: string } } = await res.json();
  if (!res.ok || !result.success) throw new Error(result.data?.message || '操作失败，请重新读取状态');
  return result.data?.message || '操作成功';
}

function Devices({ data, refresh }: { data: Sample; refresh: () => void }) {
  const router = useRouter();
  const query = useSearchParams();
  const [error, setError] = useState('');
  const devices = data.nikki.data?.devices ?? [];
  return (
    <>
      {error && (
        <div className={`u5-alert u5-alert-bad ${s.splitAlert}`} role="alert">
          <span>{error}</span>
        </div>
      )}
      <DeviceExplorer
        devices={devices}
        selectedIp={query.get('ip') ?? ''}
        canEdit={data.canEdit}
        onSelect={(ip) => window.history.replaceState(null, '', deviceUrl(ip))}
        onTrace={(domain, ip) => router.push(traceUrl(domain, ip))}
        onRenameDevice={async (deviceKey, name) => {
          setError('');
          try {
            await renameDevice(deviceKey, name);
            refresh();
          } catch (err) {
            console.error('修改设备名称失败', err);
            setError(err instanceof Error ? err.message : '修改设备名称失败');
            return false;
          }
        }}
      />
    </>
  );
}

function RouteAnalysis({ data, refresh }: { data: Sample; refresh: () => void }) {
  const query = useSearchParams();
  const router = useRouter();
  // 追踪组件会同步地址栏，锁定首次进入时的目标以免重复发起探测。
  const [domain] = useState(() => query.get('domain')?.trim() ?? '');
  const ip = query.get('ip') ?? '';
  return (
    <div className={s.trace}>
      <Trace
        embedded
        initialDomain={domain}
        clientIp={ip}
        shortcuts={data.serviceTests.data?.services.map(({ name, host }) => ({ name, host }))}
        onDevice={(client) => router.push(deviceUrl(client))}
        onPanel={(id) => router.push(BASE + '/' + ({ nikki: 'proxy', xiaomi: 'hardware', chinadns: 'chinadns', adguard: 'adguard' })[id])}
        onWritten={refresh}
      />
    </div>
  );
}

function ToolContent({ data, section, refresh, error }: Props) {
  const alertClass = section === 'devices' ? `u5-alert u5-alert-warn ${s.splitAlert}` : 'u5-alert u5-alert-warn';
  if (section === 'servers') return <Infrastructure />;
  if (section === 'clash') return <Clash />;
  if (!data) return error ? null : <ConsoleLoading label="正在同步网络状态" variant="overview" />;
  if (!data.canEdit) return <div className={alertClass} role="status">需要管理员会话</div>;
  if (section !== 'adguard' && data.router.source !== 'openwrt') {
    return <div className={alertClass} role="status">此功能需要 OpenWrt 数据源。</div>;
  }
  if (section === 'chinadns') {
    return data.config.enabledSections['chinadns-panel'] !== false
      ? <DnsSettings section="chinadns" />
      : <div className={alertClass} role="status">ChinaDNS-NG 面板已关闭。</div>;
  }
  if (section === 'adguard') {
    return data.config.enabledSections['adguard-panel'] !== false && !data.adguard.disabled
      ? (
        <DnsSettings
          section="adguard"
          adguardData={data.adguard}
          canTrace={data.router.source === 'openwrt'}
          onRefresh={refresh}
        />
      )
      : <div className={alertClass} role="status">AdGuard Home 面板已关闭或尚未配置。</div>;
  }
  if (section === 'trace') return <RouteAnalysis data={data} refresh={refresh} />;
  return <Devices data={data} refresh={refresh} />;
}

/** 所有工具复用管理台导航。 */
export default function NetworkTools(props: Props) {
  const { resolved } = useTheme();
  const { section } = props;
  const isDark = resolved === 'dark';

  const errorBanner = props.error ? (
    <div
      className={section === 'devices' ? `u5-alert u5-alert-bad ${s.splitAlert}` : 'u5-alert u5-alert-bad'}
      role="alert"
    >
      <span>{props.error}</span>
      <button type="button" className="u5-btn u5-btn-secondary" onClick={props.refresh}>
        <RefreshCw size={13} aria-hidden="true" />
        重试
      </button>
    </div>
  ) : null;

  const workspaceClass = section === 'devices'
    ? `u5-split-workspace ${s.splitWorkspace} homeopsTheme`
    : 'u5-page homeopsTheme';

  return (
    <AdminConsoleShell title={NETWORK_TOOLS[section]} eyebrow="HomeOps" bare>
      {props.isOwner && getNetworkGroup(section) ? (
        <NetworkTabs section={section} />
      ) : (
        <header className="u5-topbar px-4 max-[880px]:hidden!">
          <h1 className="u5-top-tab on">{NETWORK_TOOLS[section]}</h1>
        </header>
      )}
      <div className={workspaceClass} data-netdash-tools="" data-dark={isDark}>
        {errorBanner}
        <ToolContent {...props} />
      </div>
    </AdminConsoleShell>
  );
}
