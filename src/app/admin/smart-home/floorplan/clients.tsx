'use client';

import { Cable, ChevronDown, CircleHelp, LocateFixed, Radio, Router, Search, Unplug, Wifi, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import styles from '@/app/admin/smart-home/floorplan/clients.module.css';

import type { NetworkPoint } from '@/app/server/smart-home/floorplan';
import type { PlanClient as Client } from '@/app/server/smart-home/network-clients';

const LINKS = { root: '主路由', wired: '有线回程', wireless: '无线回程', unknown: '回程未知' };
const BANDS = { wired: '有线', '2.4g': '2.4 GHz', '5g': '5 GHz' };

function access(client: Client) {
  if (client.source === 'gateway') {
    if (client.online == null) return '状态未知';
    const kind = client.band === 'wired' ? '有线 · ' : '';
    return kind + (client.online ? '在线' : '离线');
  }
  return client.band ? BANDS[client.band] : '频段未知';
}

function Connection({ client }: { client: Client }) {
  const Icon = client.online == null ? CircleHelp : !client.online ? Unplug :
    client.band === 'wired' ? Cable : client.band ? Wifi : Radio;
  return <Icon size={14} aria-hidden="true"/>;
}

export function connections(node: NetworkPoint) {
  return [...(node.gateway ?? []), ...(node.devices ?? [])];
}

/** 设备详情可反查 AP，同一位置的主机和供电插座分别显示。 */
export function ClientStatus({ nodes, itemId }: { nodes: NetworkPoint[]; itemId: string }) {
  const rows = nodes.flatMap(node => connections(node)
    .filter(client => client.itemId === itemId)
    .map(client => ({ client, node })));
  if (!rows.length) return null;
  return <div className={styles.status} aria-label="网络连接">
    {rows.map(({ client, node }) => <div key={client.id} data-online={String(client.online)}>
      <Connection client={client}/>
      <span>{client.label}</span>
      <strong>{client.source === 'gateway' ? access(client) : node.name + ' · ' + (client.band ? access(client) : '已接入')}</strong>
    </div>)}
  </div>;
}

interface CardProps {
  node: NetworkPoint;
  nodes: NetworkPoint[];
  select: (name: string) => void;
  project: (reveal?: boolean) => void;
}

/** 地图、编号和列表从同一份明细生成，设备漫游后不会留在旧 AP 上。 */
export function Clients({ node, nodes, select, project }: CardProps) {
  const [focus, setFocus] = useState('');
  const [query, setQuery] = useState('');
  const [onlyMapped, setOnlyMapped] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const devices = connections(node);
  const mapped = devices.filter(device => device.itemId);
  const current = mapped.find(device => device.id === focus);
  const focusedId = current?.id;
  const term = query.trim().toLowerCase();
  const rows = (onlyMapped ? mapped : devices).filter(device =>
    !term || [device.name, device.label, access(device)].some(s => s?.toLowerCase().includes(term)));
  useEffect(() => { project(true); }, [project, focusedId]);
  useEffect(() => {
    if (!focusedId || !list.current) return;
    const target = list.current.querySelector<HTMLElement>('[aria-pressed=true]');
    if (target) target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focusedId]);
  function locate(client: Client) {
    setQuery('');
    setFocus(current === client ? '' : client.id);
  }
  const count = node.devices?.length;
  const extra = node.gateway?.length ?? 0;
  return <>
    <svg className={styles.links} aria-hidden="true">
      {mapped.map(client => <g key={client.id} data-client-link={client.id}
        data-source={client.source} data-band={client.band ?? 'unknown'} data-emphasis={current ? client === current ? 'on' : 'off' : 'all'}>
        {client.source === 'mesh' && <path/>}<line/><circle r="3.5"/>
      </g>)}
    </svg>
    {mapped.map((client, i) => <button type="button" className={styles.tag} key={client.id}
      data-client={client.id} data-item={client.itemId} data-band={client.band ?? 'unknown'}
      data-online={String(client.online)} data-muted={!!current && current !== client} aria-pressed={client === current}
      aria-label={[client.label, client.source === 'mesh' && '已接入' + node.name, access(client)].filter(Boolean).join(' · ')}
      onClick={() => locate(client)}>
      <Connection client={client}/>{i + 1}
      <span>{client.label} · {client.band || client.source === 'gateway' ? access(client) : '已接入 · 频段未知'}</span>
    </button>)}
    <section data-client-card="" className={styles.card} aria-label={node.name + ' 接入设备'}>
      <header>
        {node.controller ? <Router size={19}/> : <Wifi size={19}/>}
        <label>{node.name}<ChevronDown size={14}/>
          <select value={node.name} aria-label="切换网络节点" onChange={event => select(event.target.value)}>
            {nodes.map(n => <option key={n.name} value={n.name}>{n.name}</option>)}
          </select>
        </label>
        <span>{node.clients == null ? '—' : (extra ? 'Mesh ' : '') + node.clients + ' 台在线'}</span>
        <button aria-label="关闭接入设备" onClick={() => select('')}><X size={17}/></button>
      </header>
      <div className={styles.summary}>
        {node.uplink ? [node.model, LINKS[node.uplink]].join(' · ') : '未匹配到节点'}
        {node.sampledAt && <time>{new Date(node.sampledAt).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })} 更新</time>}
      </div>
      {devices.length > 0 && <div className={styles.filters}>
        <button aria-pressed={!onlyMapped} onClick={() => setOnlyMapped(false)}>明细 {devices.length}</button>
        <button aria-pressed={onlyMapped} onClick={() => setOnlyMapped(true)}>图上 {mapped.length}</button>
        <label><Search size={14}/><input data-inset-input="" aria-label="搜索接入设备" placeholder="搜索" type="search"
          value={query} onChange={event => { setFocus(''); setQuery(event.target.value); }}/></label>
      </div>}
      <div className={styles.list} ref={list} role="list" aria-label="当前节点的终端">
        {rows.map(client => {
          const index = mapped.indexOf(client);
          const name = client.label || client.name;
          return <div role="listitem" key={client.id}>
            <button type="button" disabled={index < 0} aria-pressed={client === current}
              data-online={String(client.online)} onClick={() => locate(client)} title={client.name + ' · ' + access(client)} data-band={client.band ?? 'unknown'}>
              <i>{index < 0 ? <Connection client={client}/> : index + 1}</i>
              <span>{name}{index >= 0 && <LocateFixed size={12}/>}</span>
              <small>{index >= 0 && <Connection client={client}/>}{client.band || client.source === 'gateway' ? access(client) : '已接入'}</small>
            </button>
          </div>;
        })}
        {!rows.length && <p>{count == null ? '暂时无法读取接入明细' : term ? '没有匹配的设备' :
          onlyMapped ? '当前节点没有已定位的终端' : '暂无在线终端明细'}</p>}
      </div>
      {extra > 0 && <footer>主路由单独查询 {extra} 台，未计入 Mesh</footer>}
      {count != null && node.clients != null && node.clients !== count &&
        <footer>在线 {node.clients} 台，控制器提供 {count} 台明细</footer>}
    </section>
  </>;
}
