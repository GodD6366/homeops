'use client';

import {
  ArrowDown, ArrowLeftRight, ArrowUp, Boxes, ChevronRight, Cloud, Database,
  HardDrive, Layers, Monitor, Router, Server, Thermometer,
} from 'lucide-react';
import { useId, useState } from 'react';

import { formatBytes, formatRate, formatUptime, pctSeverity, tempSeverity } from '@/app/netdash/v2/infrastructure-format';
import s from '@/app/netdash/v2/device-card.module.css';

import type { ReactNode } from 'react';
import type { HostMetricsSnapshot } from '@/app/types/netdash-infra.type';

interface DeviceCardProps {
  host: HostMetricsSnapshot;
  history: HostMetricsSnapshot[];
  children: ReactNode;
}

function deviceIdentity(host: HostMetricsSnapshot) {
  if (host.role === 'router') return { icon: Router, color: 'blue' };
  if (host.role === 'nas-fnos') return { icon: Database, color: 'teal' };
  if (host.role === 'hypervisor') return { icon: Layers, color: 'orange' };
  if (host.system?.os.includes('macOS') || /mac mini/i.test(host.hostName)) return { icon: Monitor, color: 'violet' };
  if (host.role === 'docker') return { icon: Boxes, color: 'blue' };
  if (host.transport === 'proxmox') return { icon: HardDrive, color: 'orange' };
  if (host.transport === 'ssh') return { icon: Cloud, color: 'sky' };
  return { icon: Server, color: 'blue' };
}

interface GaugeProps {
  label: string;
  pct: number | null;
  caption: string;
  value?: string;
  hint: string;
  onSwitch?: () => void;
}

function Gauge({ label, pct, caption, value, hint, onSwitch }: GaugeProps) {
  const progress = Math.min(100, Math.max(0, pct ?? 0));
  const content = <>
    <span className={s.label}>{label}{onSwitch && <ArrowLeftRight size={10} aria-hidden />}</span>
    <span className={s.dial} data-level={pctSeverity(pct)}>
      <svg viewBox="0 0 64 64" aria-hidden>
        <circle cx="32" cy="32" r="28" />
        {progress > 0 && <circle cx="32" cy="32" r="28" pathLength={100}
          strokeDasharray={`${progress} 100`} strokeLinecap="round" transform="rotate(-90 32 32)" />}
      </svg>
      <b>{value ?? (pct === null ? '—' : `${Math.round(pct)}%`)}</b>
    </span>
    <span className={s.caption}>{caption}</span>
  </>;
  return onSwitch
    ? <button type="button" className={s.gauge} title={hint} onClick={onSwitch}>{content}</button>
    : <div className={s.gauge} title={hint}>{content}</div>;
}

type Series = (number | null)[];

function Sparkline({ first, second }: { first: Series; second: Series }) {
  const peak = second.length ? Math.max(1, ...[...first, ...second].map(value => value ?? 0)) : 100;
  return <svg className={s.plot} viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden>
    {[first, second].map((values, index) => {
      const points = values.map((v, i) => v === null ? null : {
        x: values.length === 1 ? 97 : 3 + 94 * i / (values.length - 1),
        y: 32 - 28 * v / peak,
      });
      const last = points.at(-1);
      if (!last) return null;
      return <g key={index}>
        <path d={points.map((pt, i) => pt ? `${points[i - 1] ? 'L' : 'M'}${pt.x} ${pt.y}` : '').join(' ')} />
        <circle cx={last.x} cy={last.y} r="2.4" />
      </g>;
    })}
  </svg>;
}

interface TrendProps {
  label: string;
  first: Series;
  second?: Series;
  names?: [string, string];
}

function Trend({ label, first, second, names }: TrendProps) {
  const main = first.at(-1);
  const other = second?.at(-1);
  const unit = (value: number | null | undefined) => formatRate(value).replace(' ', '');
  return <div className={s.trend} title={names ? `${names[0]} ${unit(main)} · ${names[1]} ${unit(other)}` : label}>
    <div>
      <span className={s.label}>{label}</span>
      {names ? <>
        <span><ArrowDown aria-label={names[0]} size={11} />{unit(main)}</span>
        <span><ArrowUp aria-label={names[1]} size={11} />{unit(other)}</span>
      </> : <span>{main == null ? '—' : `${main.toFixed(1)}%`}</span>}
    </div>
    <Sparkline first={first} second={second ?? []} />
  </div>;
}

/** 设备摘要沿用 HomeOps 的下载绿、上传蓝，详情保留传感器、卷、服务及管理入口。 */
export default function DeviceCard({ host, history, children }: DeviceCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [load, setLoad] = useState(false);
  const [swap, setSwap] = useState(false);
  const [mount, setMount] = useState('');
  const detailsId = useId();
  const { cpu, memory, system, network, filesystems } = host;
  const { icon: Icon, color } = deviceIdentity(host);
  const isLoad = load && cpu.load1 !== null;
  const canSwap = !!memory.swapTotalBytes && memory.swapUsedBytes !== null;
  const isSwap = swap && canSwap;
  const swapPct = memory.swapTotalBytes && memory.swapUsedBytes !== null
    ? memory.swapUsedBytes / memory.swapTotalBytes * 100 : null;
  const disk = filesystems.find(f => f.mount === mount)
    ?? filesystems.find(f => f.mount === '/System/Volumes/Data')
    ?? (host.role === 'nas-fnos' ? filesystems.find(f => f.mount === '/fs') : undefined)
    ?? (host.proxmox ? filesystems.reduce((largest, f) => f.totalBytes > largest.totalBytes ? f : largest, filesystems[0]) : undefined)
    ?? filesystems.find(f => f.mount === '/') ?? filesystems[0];
  const canChangeDisk = filesystems.length > 1;
  const subtitle = host.role === 'nas-fnos' ? '飞牛 fnOS' : system?.os || system?.hostname;
  const loadText = [cpu.load1, cpu.load5, cpu.load15].map(v => v ?? '—').join(' / ');
  const hasNetwork = network.rxBytesPerSec !== null || network.txBytesPerSec !== null;
  return <article className={s.device} data-open={expanded} data-online={host.online}>
    <button type="button" className={s.heading} aria-expanded={expanded} aria-controls={detailsId}
      onClick={() => setExpanded(!expanded)}>
      <span className={s.avatar} data-color={color}><Icon size={21} strokeWidth={1.8} aria-hidden /></span>
      <span className={s.identity}>
        <strong title={host.hostName}>{host.hostName}</strong>
        <span><i aria-label={host.online ? '在线' : '离线'} role="img" />
          <span>{host.online ? subtitle : '离线'}</span></span>
      </span>
      <span className={s.status}>
        {host.maxTempC !== null && <b data-level={tempSeverity(host.maxTempC)}>
          <Thermometer size={13} aria-hidden />{Math.round(host.maxTempC)}°C</b>}
        {system && <span>运行 {formatUptime(system.uptimeSec)}</span>}
      </span>
      <ChevronRight className={s.chevron} size={16} aria-hidden />
    </button>
    {host.online ? <div className={s.metrics}>
      <Gauge label={isLoad ? '负载' : 'CPU'}
        pct={isLoad ? (cpu.cores && cpu.load1 !== null ? cpu.load1 / cpu.cores * 100 : null) : cpu.usagePct}
        value={isLoad ? String(cpu.load1) : undefined}
        caption={isLoad ? loadText : cpu.cores ? `${cpu.cores} 核` : '使用率'}
        hint={cpu.load1 === null ? 'CPU 使用率' : `切换 CPU 与系统负载（1 / 5 / 15 分钟） · ${loadText}`}
        onSwitch={cpu.load1 === null ? undefined : () => setLoad(!isLoad)} />
      <Gauge label={isSwap ? '交换' : '内存'} pct={isSwap ? swapPct : memory.usedPct}
        caption={formatBytes(isSwap ? memory.swapTotalBytes : memory.totalBytes)}
        hint={canSwap ? '切换内存与交换空间' : '物理内存使用率'}
        onSwitch={canSwap ? () => setSwap(!isSwap) : undefined} />
      <Gauge label={mount && disk ? disk.mount : '磁盘'} pct={disk?.usedPct ?? null} caption={formatBytes(disk?.totalBytes)}
        hint={disk ? `${disk.mount} · ${formatBytes(disk.usedBytes)} / ${formatBytes(disk.totalBytes)}${canChangeDisk ? ' · 点击切换卷' : ''}` : '无磁盘容量数据'}
        onSwitch={canChangeDisk ? () => setMount(filesystems[(filesystems.indexOf(disk) + 1) % filesystems.length].mount) : undefined} />
      <div className={s.trends}>
        {hasNetwork ? <Trend label="网络" names={['接收', '发送']} first={history.map(p => p.network.rxBytesPerSec)}
          second={history.map(p => p.network.txBytesPerSec)} />
          : <Trend label="CPU 趋势" first={history.map(p => p.cpu.usagePct)} />}
        {host.diskIo ? <Trend label="磁盘 I/O" names={['读取', '写入']} first={history.map(p => p.diskIo?.readBytesPerSec ?? null)}
          second={history.map(p => p.diskIo?.writeBytesPerSec ?? null)} />
          : <Trend label="内存趋势" first={history.map(p => p.memory.usedPct)} />}
      </div>
    </div> : <p className={s.error}>{host.error || '无法连接主机'}</p>}
    <div className={s.details} id={detailsId} hidden={!expanded}>{expanded && children}</div>
  </article>;
}
