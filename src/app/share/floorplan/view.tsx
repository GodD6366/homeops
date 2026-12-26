'use client';

import { Link2Off } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { parseLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import { planRequest } from '@/app/admin/smart-home/floorplan/plan-request';
import styles from '@/app/admin/smart-home/floorplan/plan.module.css';
import { Plan } from '@/app/admin/smart-home/floorplan/view';

import type { HomePlan } from '@/app/server/smart-home/floorplan';
import type { HomeEntity, SceneReading } from '@/app/types/smart-home.type';

interface VisitorFrame {
  plan?: HomePlan;
  expiresAt: number;
  revision?: string;
  live: boolean;
  hasNetwork: boolean;
  readings?: SceneReading[] | null;
}

interface ModelProps extends VisitorFrame {
  plan: HomePlan;
  token: string;
  refresh: () => Promise<void>;
}

/** 只按公开模型的槽位还原卡片读数，无需请求管理端快照、历史或实体目录。 */
function Model({ plan, readings, hasNetwork, live, token, refresh }: ModelProps) {
  const data = useMemo(() => {
    if (!readings) return;
    const rows = new Map(readings.map(row => [row.id, row]));
    const entities: HomeEntity[] = [];
    for (const item of plan.items) {
      if (!item.deviceId) continue;
      for (const [slot, id] of item.readings.entries()) {
        const row = rows.get(id);
        if (!row) continue;
        const label = item.model === 'heaterCabinet' && ['', '进水温度', '水流量'][slot];
        entities.push({
          id, domain: id.split('.')[0], name: label || item.name || '', area: item.zone,
          device: item.name ?? '', deviceId: item.deviceId, state: row.state, updated: row.updated,
          category: '设备', unit: row.unit ?? '', details: { ...row.details },
        });
      }
    }
    return { entities, directory: [], warnings: [] };
  }, [readings, plan]);
  const params = new URLSearchParams(location.search);
  return <Plan plan={plan} hasNetwork={hasNetwork} guestToken={token} isLive={live}
    initialLayers={parseLayers(params.get('layers') ?? undefined)} initialZone={params.get('zone') ?? undefined}
    data={data} refresh={refresh} loading={live && !data}/>;
}

function subscribe(callback: () => void) {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

/** 凭证留在 URL 片段中，页面请求和来源网址均不携带凭证。切换链接时立即卸载旧场景。 */
export default function SharedFloorplan() {
  const token = useSyncExternalStore(subscribe, () => location.hash.slice(1), () => null);
  return <Viewer key={token} token={token}/>;
}

function Viewer({ token }: { token: string | null }) {
  const reload = useRef<() => Promise<void>>(async () => {});
  const [scene, setScene] = useState<VisitorFrame & { plan: HomePlan }>();
  const [status, setStatus] = useState<'loading' | 'invalid' | 'error'>('loading');
  useEffect(() => {
    if (!token) return;
    let timer: number;
    let current: (VisitorFrame & { plan: HomePlan }) | undefined;
    let lastReadings = '';
    let stopped = false;
    let pending: AbortController | undefined;
    async function refresh() {
      if (stopped || pending || document.hidden) return;
      window.clearTimeout(timer);
      const controller = new AbortController();
      pending = controller;
      const timeout = window.setTimeout(() => controller.abort(), 12_000);
      try {
        const query = !current ? 'view=scene' : current.live ?
          'view=scene&revision=' + current.revision : 'view=scene&check=1';
        const response = await planRequest(token ?? '', query, controller.signal);
        if (stopped) return;
        if (response.status === 404) {
          stopped = true;
          setScene(undefined);
          setStatus('invalid');
          return;
        }
        if (!response.ok) throw new Error();
        const { data }: { data: VisitorFrame } = await response.json();
        if (stopped) return;
        const plan = data.plan ?? current?.plan;
        if (!plan) throw new Error();
        const key = JSON.stringify(data.readings ?? null);
        if (data.plan || key !== lastReadings || current?.live !== data.live || current?.hasNetwork !== data.hasNetwork) {
          current = { ...data, plan };
          lastReadings = key;
          setScene(current);
        }
        const delay = !data.live ? 15_000 : data.readings ? 2000 : 1000;
        timer = window.setTimeout(refresh, Math.min(delay, Math.max(1000, data.expiresAt - Date.now())));
      } catch {
        if (!stopped) {
          current = undefined;
          setScene(undefined);
          setStatus('error');
          timer = window.setTimeout(refresh, 15_000);
        }
      } finally {
        window.clearTimeout(timeout);
        pending = undefined;
      }
    }
    reload.current = refresh;
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      pending?.abort();
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [token]);

  if (scene && token) return <Model key={scene.live ? 'live' : 'static'} {...scene} token={token} refresh={() => reload.current()}/>;
  const invalid = token === '' || status === 'invalid';
  return (
    <main className={styles.stage}>
      <div className="grid h-full place-content-center justify-items-center gap-4 text-center" role="status">
        {invalid && <Link2Off size={28}/>}
        <h1 className="text-lg font-semibold">{invalid ? '分享链接无效或已过期' :
          status === 'error' ? '暂时无法查看户型图' : '正在载入户型图…'}</h1>
        {!invalid && status === 'error' && <button className="rounded-full bg-white/10 px-5 py-3"
          onClick={() => location.reload()}>重新加载</button>}
      </div>
    </main>
  );
}
