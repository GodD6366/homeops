'use client';

import { X } from 'lucide-react';
import { useEffect, useState } from 'react';

import styles from '@/app/admin/smart-home/floorplan/nas-inspector.module.css';
import plan from '@/app/admin/smart-home/floorplan/plan.module.css';
import { diskTempSeverity, fetchApiJson, formatRate, formatUptime } from '@/app/netdash/v2/infrastructure-format';

import type { DriveHostSnapshot, HostMetricsSnapshot } from '@/app/types/netdash-infra.type';

const REFRESH_MS = 15_000;
const LINKS = [['servers', '服务器'], ['drive', '存储管理'], ['docker', '容器管理']] as const;

interface NasInspectorProps {
  hostId: string;
  name?: string;
  zone: string;
  close: () => void;
}

/** 两条采集链路独立刷新。休眠、关闭和切换设备时取消旧请求。 */
function useSnapshot<T extends HostMetricsSnapshot | DriveHostSnapshot>(section: 'servers' | 'drive', hostId: string) {
  const [snapshot, setSnapshot] = useState<T | null>();
  useEffect(() => {
    let timer: number;
    let request: AbortController | undefined;
    async function load() {
      const controller = new AbortController();
      request = controller;
      try {
        const url = '/api/netdash/infra/' + section + '?hostId=' + encodeURIComponent(hostId);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
        const result = await fetchApiJson<{ hosts: T[] }>(url, { signal });
        const host = result.hosts.find(row => row.hostId === hostId);
        if (!controller.signal.aborted) setSnapshot(host?.online ? host : null);
      } catch {
        if (!controller.signal.aborted) setSnapshot(null);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, REFRESH_MS);
      }
    }
    function stop() {
      window.clearTimeout(timer);
      request?.abort();
    }
    function sync() {
      stop();
      if (document.hidden) setSnapshot(undefined);
      else void load();
    }
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', sync);
    };
  }, [section, hostId]);
  return snapshot;
}

function quantity(n: number | null | undefined, unit: string) {
  return n == null || !Number.isFinite(n) ? '—' : Number(n.toFixed(1)) + unit;
}

function capacity(bytes: number) {
  return bytes >= 1e12 ? Number((bytes / 1e12).toFixed(2)) + ' TB' : quantity(bytes / 1e9, ' GB');
}

function Storage({ drive }: { drive: DriveHostSnapshot }) {
  const { summary, disks } = drive;
  // 只列出 fnOS 数据卷，避免把聚合挂载和底层 RAID 重复计算。
  const volumes = drive.pools.filter(pool => pool.kind === 'fnos-vol');
  return <>
    <div className={styles.line}><b>存储 · {quantity(summary.usedPct, '%')}</b>
      <span>可用 {capacity(summary.availBytes)} / 共 {capacity(summary.totalBytes)}</span></div>
    {volumes.map(pool => {
      const warning = pool.usedPct >= 90 || pool.status === 'degraded';
      return <div className={styles.volume} key={pool.id} data-warning={warning}>
        <span>{pool.mountPoint}</span>
        <meter min={0} max={100} value={pool.usedPct} aria-label={pool.mountPoint + ' 使用率'}/>
        <b>{quantity(pool.usedPct, '%')}</b>
        <span>{pool.status === 'degraded' ? '已降级' : warning ? '空间紧张' : '余 ' + capacity(pool.availBytes)}</span>
      </div>;
    })}
    <div className={styles.line}><b>硬盘温度</b>
      <span>{disks.length ? disks.length + ' 块' : '暂无磁盘数据'}
        {disks.some(disk => disk.health.smartPassed == null) && ' · SMART 未完整上报'}</span></div>
    <div className={styles.disks}>{disks.map(disk => {
      const { tempC, smartPassed, status } = disk.health;
      const warning = smartPassed === false || status === 'warning' || status === 'critical';
      return <div key={disk.name} data-warning={warning || ['danger', 'warn'].includes(diskTempSeverity(tempC))}>
        <span>{disk.name}</span><b>{quantity(tempC, '°C')}</b>{warning && <span>请检查</span>}
      </div>;
    })}</div>
  </>;
}

export function NasInspector({ hostId, name, zone, close }: NasInspectorProps) {
  const host = useSnapshot<HostMetricsSnapshot>('servers', hostId);
  const drive = useSnapshot<DriveHostSnapshot>('drive', hostId);
  const sample = host ?? drive;
  const status = sample ? '在线' : host === undefined || drive === undefined ? '读取中' : '连接不可用';
  const temperature = host?.temperatures.find(t => t.label === 'x86_pkg_temp' || /Package id|Tctl/.test(t.label));
  return <section role="dialog" aria-label={name} className={plan.inspector}>
    <header>
      <div><small>{zone} · {sample ? new Date(sample.sampledAt).toLocaleTimeString('zh-CN', { hour12: false }) + ' 采样' : 'NAS 监控'}</small>
        <h2>{name} <strong data-tone={sample ? 'read' : 'missing'}>{status}</strong></h2>
      </div>
      <button aria-label="关闭设备详情" onClick={close}><X size={18}/></button>
    </header>
    <div className={styles.body}>
      {host ? <>
        <div className={styles.stats}>
          <div>CPU<b>{quantity(host.cpu.usagePct, '%')}</b></div>
          <div>内存<b>{quantity(host.memory.usedPct, '%')}</b></div>
          <div>CPU 温度<b>{quantity(temperature?.tempC, '°C')}</b></div>
        </div>
        <div className={styles.rates}>
          <span>下载 <b>{formatRate(host.network.rxBytesPerSec)}</b></span>
          <span>上传 <b>{formatRate(host.network.txBytesPerSec)}</b></span>
          <span>读取 <b>{formatRate(host.diskIo?.readBytesPerSec)}</b></span>
          <span>写入 <b>{formatRate(host.diskIo?.writeBytesPerSec)}</b></span>
        </div>
        <span>已运行 {formatUptime(host.system?.uptimeSec)}</span>
      </> : <span>{host === null ? '主机指标暂不可用' : '正在读取主机指标…'}</span>}
      {drive ? <Storage drive={drive}/> : <span>{drive === null ? '存储指标暂不可用' : '正在读取存储指标…'}</span>}
      <nav className={styles.links} aria-label="NAS 管理">
        {LINKS.map(([path, label]) => <a key={path} href={'/admin/netdash/v2/' + path + '?host=' + encodeURIComponent(hostId)}>{label}</a>)}
      </nav>
    </div>
  </section>;
}
