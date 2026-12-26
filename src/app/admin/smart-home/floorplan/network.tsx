'use client';

import { Router, Wifi } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Clients } from '@/app/admin/smart-home/floorplan/clients';
import { inZone } from '@/app/admin/smart-home/floorplan/map-layers';
import { planRequest } from '@/app/admin/smart-home/floorplan/plan-request';
import styles from '@/app/admin/smart-home/floorplan/plan.module.css';

import type { HomePlan, NetworkPoint } from '@/app/server/smart-home/floorplan';

interface NetworkProps {
  nodes?: NetworkPoint[];
  error: boolean;
  selected: string;
  zone?: HomePlan['zones'][number];
  select: (name: string) => void;
  project: (reveal?: boolean) => void;
}

/** 仅在查看网络图层或网络设备卡片且页面可见时采集。 */
export function usePlanNetwork(enabled: boolean, token?: string) {
  const [nodes, setNodes] = useState<NetworkPoint[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let pending = false;
    const controller = new AbortController();
    async function refresh() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const res = await planRequest(token, 'view=network', controller.signal);
        const json = await res.json();
        if (!res.ok || !json.success || !Array.isArray(json.data)) throw new Error();
        setNodes(json.data);
        setError(false);
      } catch {
        if (!controller.signal.aborted) {
          setError(true);
          setNodes(undefined);
        }
      } finally {
        pending = false;
      }
    }
    void refresh();
    const timer = setInterval(refresh, 15000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      setNodes(undefined);
      setError(false);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled, token]);
  return { nodes, error };
}

export function Network({ selected, select, project, zone, nodes, error }: NetworkProps) {
  useEffect(() => { project(); }, [nodes, project, zone, selected]);
  if (!nodes?.length) return <span className={styles.loading} role="status">
    {error ? '暂时无法读取网络' : nodes ? '原户型没有网络点位' : '正在读取网络…'}
  </span>;

  const current = nodes.find(node => node.name === selected);
  const visible = nodes.filter(node => inZone(zone, node.x, node.z));
  return <>
    <svg className={styles.leaders} aria-hidden="true">
      {visible.map(node => <g key={node.name} data-leader="">
        <path/><circle r="3"/>
      </g>)}
    </svg>
    {visible.map(node => {
      const active = selected === node.name;
      return <button type="button" key={node.name} className={styles.node}
        data-network={node.name} data-x={node.x} data-z={node.z} data-y={node.heightMm ?? 220} aria-expanded={active}
        onClick={() => select(active ? '' : node.name)}>
        {node.controller ? <Router size={16}/> : <Wifi size={16}/>}
        {node.name}{node.panelName && ' · ' + node.panelName} <b>{node.clients ?? '—'} 台</b>
      </button>;
    })}
    {current && <Clients key={current.name} node={current} nodes={nodes} select={select} project={project}/>}
  </>;
}
