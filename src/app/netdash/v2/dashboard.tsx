'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import NetworkTabs from '@/app/netdash/v2/network-tabs';
import NetworkTools from '@/app/netdash/v2/network-tools';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { isNetworkTool, NETDASH_MODULES } from '@/app/netdash/v2/modules';
import { dailyBytes, toTelemetry } from '@/app/netdash/v2/adapter';

import type { NetDashResponse } from '@/app/server/netdash-dashboard.server';
import type { MeshSnapshot, ProxySnapshot } from '@/app/netdash/v2/telemetry';
import type { NetDashTrends } from '@/app/server/netdash-metrics.server';

type DashboardSample = NetDashResponse & { canEdit: boolean; mesh?: MeshSnapshot | null };

/** 仅在前台轮询，上一轮返回后再计时，避免慢请求重叠。 */
function useDashboard(includeMesh: boolean, isTool: boolean, enabled: boolean) {
  const [data, setData] = useState<DashboardSample>();
  const [error, setError] = useState('');
  const [isPaused, setPaused] = useState(false);
  const [volume, setVolume] = useState<number>();
  const refreshRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let nextTrend = 0;
    let timer: number;
    let request: AbortController | undefined;
    function cancel() {
      clearTimeout(timer);
      request?.abort();
    }
    async function update() {
      cancel();
      if (document.hidden) return;
      request = new AbortController();
      const { signal } = request;
      try {
        const response = await fetch(includeMesh ? '/api/netdash?mesh=1' : '/api/netdash', {
          cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        });
        if (signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setData(undefined);
          window.location.replace(response.status === 401 ? '/login' : '/homepage');
          return;
        }
        const result: { success: boolean; data?: DashboardSample } = await response.json();
        if (!response.ok || !result.success || !result.data) throw new Error('读取监控数据失败');
        if (!signal.aborted) {
          setData(result.data);
          setError('');
          if (!isTool && result.data.config.enabledSections['wan-traffic'] && Date.now() >= nextTrend) {
            nextTrend = (Math.floor(Date.now() / 300_000) + 1) * 300_000 + 35_000;
            try {
              const res = await fetch('/api/netdash/trends?hours=25', {
                cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
              });
              const trends: { data?: { data?: NetDashTrends } } = await res.json();
              if (!signal.aborted) setVolume(trends.data?.data && dailyBytes(trends.data.data));
            } catch (error) {
              if (!signal.aborted) {
                setVolume(undefined);
                console.error('读取网络用量趋势失败', error);
              }
            }
          }
        }
      } catch (err) {
        if (signal.aborted) return;
        console.error('网络概览加载失败', err);
        setError('监控数据暂时无法更新');
      }
      if (!signal.aborted && !isPaused) timer = window.setTimeout(update, isTool ? 30_000 : 5000);
    }
    function onVisibility() {
      if (document.hidden) cancel();
      else if (!isPaused) void update();
    }
    refreshRef.current = update;
    if (!isPaused) void update();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancel();
      refreshRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isPaused, includeMesh, isTool, enabled]);
  const refresh = useCallback(() => {
    if (!data) setError('');
    refreshRef.current?.();
  }, [data]);
  return { data, error, volume, isPaused, setPaused, refresh };
}

/** 仅在需要代理明细的模块前台读取。其他页面不附带域名和代理节点。 */
function useProxySnapshot(active: boolean, paused: boolean) {
  const [sample, setSample] = useState<ProxySnapshot>();
  const [failed, setFailed] = useState(false);
  const refreshProxy = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!active || paused) return;
    let timer: number;
    let request: AbortController | undefined;
    function cancel() {
      request?.abort();
      clearTimeout(timer);
    }
    async function read() {
      cancel();
      if (document.hidden) return;
      request = new AbortController();
      const { signal } = request;
      try {
        const res = await fetch('/api/netdash/route-trace?dashboard=proxy', {
          cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        });
        if (!res.ok) throw new Error('代理链路不可用');
        const json: {success: boolean; data?: ProxySnapshot} = await res.json();
        if (!json.success || !json.data) throw new Error('代理采样不可用');
        if (!signal.aborted) {
          setSample(json.data);
          setFailed(false);
        }
      } catch (error) {
        if (!signal.aborted) {
          console.error('读取代理面板失败', error);
          setFailed(true);
        }
      }
      if (!signal.aborted) timer = window.setTimeout(read, 4000);
    }
    refreshProxy.current = read;
    document.addEventListener('visibilitychange', read);
    void read();
    return () => {
      cancel();
      refreshProxy.current = null;
      document.removeEventListener('visibilitychange', read);
    };
  }, [active, paused]);
  return { refreshProxy, mihomo: active && !failed ? sample : undefined, proxyUnavailable: active && failed };
}

interface DashboardProps {
  isOwner: boolean;
  apAddresses?: Record<string, string>;
  canOpenFloorplan: boolean;
}

interface LoadingProps {
  title: string;
  waitingForData: boolean;
  error: string;
  retry: () => void;
}

function DashboardLoading({ title, waitingForData, error, retry }: LoadingProps) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 8000);
    return () => window.clearTimeout(timer);
  }, []);

  const status = waitingForData ? '正在同步网络状态' : '正在加载' + title;
  const delay = waitingForData ? '网络数据响应较慢' : '页面加载时间较长';
  return (
    <div className="absolute inset-0 overflow-auto bg-[var(--u5-canvas)]">
      <header className="u5-topbar px-4 max-[880px]:hidden!">
        <h1 className="u5-top-tab on">{title}</h1>
      </header>
      <div className="mx-auto max-w-[1480px] p-[var(--u5-gutter)]">
        {(error || slow) && (
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-[var(--u5-ink-2)]" role={error ? 'alert' : 'status'}>
            {error || delay}
            <button type="button" className="u5-btn u5-btn-secondary" onClick={retry}>重试</button>
          </div>
        )}
        {!error && <ConsoleLoading label={status} variant="overview" />}
      </div>
    </div>
  );
}

/** HomeLab 模块按需读取各自的数据，宿主控制导航、鉴权和共享遥测。 */
export default function Dashboard({ apAddresses, canOpenFloorplan, isOwner }: DashboardProps) {
  const router = useRouter();
  const query = useSearchParams().toString();
  const frame = useRef<HTMLIFrameElement>(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [mounted, setMounted] = useState(false);
  const attachFrame = useCallback((element: HTMLIFrameElement | null) => {
    frame.current = element;
    if (!element) setMounted(false);
  }, []);
  const [frameAttempt, setFrameAttempt] = useState(0);
  const [dataAttempt, setDataAttempt] = useState(0);
  const section = usePathname().replace(/^\/(?:admin\/)?netdash\/v2\/?/, '').replace(/\/$/, '') || 'overview';
  const includeMesh = ['overview', 'clients', 'topology', 'hardware'].includes(section);
  // 独立工具有自己的权限检查和查询，避免连接路由器超时影响服务器管理。
  const needsDashboard = !['servers', 'docker', 'drive', 'speed', 'settings', 'clash'].includes(section);
  const { data, error, volume, isPaused, setPaused, refresh } = useDashboard(includeMesh, isNetworkTool(section), needsDashboard);
  const showProxy = section === 'proxy' || section === 'clients';
  const { mihomo, proxyUnavailable, refreshProxy } = useProxySnapshot(
    showProxy && data?.router.source === 'openwrt' && !data.nikki.disabled, isPaused,
  );
  // 跨模块复用已加载的 iframe。页内标签和浏览器后退仍由上游路由处理。
  useLayoutEffect(() => {
    frame.current?.contentWindow?.postMessage('netdash:route', location.origin);
  }, [section, query]);

  useEffect(() => {
    function receive(event: MessageEvent<unknown>) {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data === 'netdash:floorplan' && canOpenFloorplan) {
        router.push('/admin/smart-home/floorplan?layers=network');
        return;
      }
      if (event.data === 'netdash:devices-updated') refresh();
      const message = event.data as { type?: string; href?: string; replace?: boolean } | null;
      if (message?.type === 'netdash:navigate' && typeof message.href === 'string') {
        const path = message.href.split('?')[0];
        const base = '/admin/netdash/v2';
        const target = path.slice(base.length + 1);
        if (path !== base && (!path.startsWith(base + '/') ||
          (!isNetworkTool(target) && !Object.hasOwn(NETDASH_MODULES, target)))) return;
        if (message.replace) router.replace(message.href);
        else router.push(message.href);
      }
      if (event.data === 'netdash:mounted') setMounted(true);
      if (event.data === 'netdash:proxy-updated') refreshProxy.current?.();
      if (event.data === 'netdash:toggle') setPaused(value => !value);
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [setPaused, refreshProxy, refresh, router, canOpenFloorplan]);
  useEffect(() => {
    if (!needsDashboard) {
      frame.current?.contentWindow?.postMessage({ type: 'netdash:ready' }, location.origin);
      return;
    }
    if (data) frame.current?.contentWindow?.postMessage({
      type: 'netdash:snapshot', payload: {
        ...toTelemetry(data, isPaused, !!error, volume, data.canEdit), mihomo, proxyUnavailable,
        apAddresses, canOpenFloorplan, mesh: data.mesh,
      },
    }, location.origin);
  }, [data, error, volume, isPaused, frameVersion, mihomo, proxyUnavailable, apAddresses, canOpenFloorplan, needsDashboard]);

  if (isNetworkTool(section)) {
    return <NetworkTools key={section} section={section} isOwner={isOwner} data={data} error={needsDashboard ? error : ''} refresh={refresh} />;
  }
  if (!Object.hasOwn(NETDASH_MODULES, section)) return null;
  const policyUnavailable = section === 'policy' && data && (!data.canEdit || data.router.source !== 'openwrt');
  const title = NETDASH_MODULES[section as keyof typeof NETDASH_MODULES] ?? NETDASH_MODULES.overview;
  const waitingForData = needsDashboard && !data;
  function retry() {
    if (waitingForData) {
      setDataAttempt(value => value + 1);
      refresh();
    } else {
      setFrameAttempt(value => value + 1);
    }
  }
  return <AdminConsoleShell title={title} eyebrow="HomeOps" bare>
    <div className="flex h-dvh flex-col max-[880px]:h-[calc(100dvh-56px)]">
      {isOwner && <NetworkTabs section={section} className={section === 'proxy' ? 'md:hidden!' : undefined} />}
      {policyUnavailable ? <p className="p-5">安全与策略需要管理员会话和 OpenWrt 数据源。</p>
        : <div className="relative min-h-0 flex-1">
          <iframe key={frameAttempt} ref={attachFrame} title={title} className="block h-full w-full border-0"
            inert={!mounted || waitingForData} src="/netdash-v2/index.html?v=12" onLoad={() => setFrameVersion(value => value + 1)} />
          {(!mounted || waitingForData) && <DashboardLoading key={waitingForData ? 'data-' + dataAttempt : 'frame-' + frameAttempt}
            title={title} waitingForData={waitingForData} error={waitingForData ? error : ''} retry={retry} />}
        </div>}
    </div>
  </AdminConsoleShell>;
}
