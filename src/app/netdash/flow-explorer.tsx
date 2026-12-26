'use client';

import {
  Check,
  Gauge,
  Maximize2,
  Minimize2,
  Monitor,
  Network,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useBoardFullscreen } from '@/app/netdash/use-board-fullscreen';
import s from '@/app/netdash/flow-explorer.module.css';
import type { NetworkFlow, NetworkFlows } from '@/app/server/netdash-flows.server';

export interface Device {
  key?: string;
  mac?: string;
  name: string;
  ip: string;
  online: boolean;
  inSpeed: number;
  outSpeed: number;
}

interface ExplorerProps {
  devices: Device[];
  selectedIp: string;
  canEdit?: boolean;
  onSelect: (ip: string) => void;
  onTrace: (domain: string, ip?: string) => void;
  onRenameDevice?: (deviceKey: string, name: string) => Promise<void | false>;
  onOpenLimits?: () => void;
}

const clock = (time: number) => new Date(time).toLocaleTimeString('zh-CN', { hour12: false });

function bytes(value: number) {
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, value)) / 10));
  return `${(value / 1024 ** unit).toFixed(unit ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][unit]}`;
}

export function rate(rows: NetworkFlow[]) {
  const sampled = rows.filter(row => row.rate !== null);
  return sampled.length ? sampled.reduce((total, row) => total + (row.rate ?? 0), 0) : null;
}

export function speed(value: number | null) {
  return value === null ? '采样中' : bytes(value) + '/s';
}

/**
 * 同一页面只在查看实时链路时请求数据：
 * - 页面隐藏暂停，切回前台通过 visibilitychange 立即唤醒；
 * - 单次抖动报错时保留上一帧有效拓扑，避免整屏闪烁清空。
 */
export function useNetworkFlows(active: boolean, includeDns = false) {
  const [data, setData] = useState<NetworkFlows>();
  const [hasDnsSample, setHasDnsSample] = useState(false);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const readNowRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    let disposed = false;
    let inFlight: AbortController | null = null;
    let timer = 0;

    async function read(manual = false) {
      if (disposed || (!manual && document.hidden)) return;
      inFlight?.abort();
      const controller = new AbortController();
      inFlight = controller;
      if (manual) setRefreshing(true);
      try {
        const endpoint = '/api/netdash/route-trace' + (includeDns ? '?devices=1' : '');
        const res = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error(json.data?.message || '实时链路读取失败');
        if (!controller.signal.aborted && !disposed) {
          setData(json.data);
          setHasDnsSample(includeDns);
          setError('');
        }
      } catch (err) {
        if (!controller.signal.aborted && !disposed) {
          setError(err instanceof Error ? err.message : '实时链路读取失败');
        }
      } finally {
        if (inFlight === controller) inFlight = null;
        if (manual && !disposed) setRefreshing(false);
        if (active && !disposed && !document.hidden) {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => void read(false), 4000);
        }
      }
    }

    readNowRef.current = () => read(true);

    const onVisibility = () => {
      window.clearTimeout(timer);
      if (active && !document.hidden && !disposed) {
        void read(false);
      } else {
        inFlight?.abort();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    if (active) void read(false);
    return () => {
      disposed = true;
      readNowRef.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      inFlight?.abort();
      window.clearTimeout(timer);
    };
  }, [active, includeDns]);

  const refresh = useCallback(() => {
    void readNowRef.current?.();
  }, []);

  return { data, error, dns: hasDnsSample ? data?.dns : undefined, refresh, refreshing };
}

export function groupBy<T>(items: T[], key: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const rows = groups.get(name);
    if (rows) rows.push(item);
    else groups.set(name, [item]);
  }
  return [...groups.entries()];
}

export default function DeviceExplorer({
  devices,
  selectedIp,
  canEdit,
  onSelect,
  onTrace,
  onRenameDevice,
  onOpenLimits,
}: ExplorerProps) {
  const [paused, setPaused] = useState(false);
  const [search, setSearch] = useState('');
  const [detailFilter, setDetailFilter] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const { panel, full, screenError, exit, toggleFull } = useBoardFullscreen();
  const { data, error, refresh, refreshing } = useNetworkFlows(!paused, true);

  const rows = useMemo(() => data?.mihomo?.rows ?? [], [data]);
  const queries = useMemo(() => data?.dns ?? [], [data]);
  const term = search.trim().toLowerCase();
  const detailTerm = detailFilter.trim().toLowerCase();

  const { ips, named } = useMemo(() => {
    const sources = new Set([...rows.map(row => row.client), ...queries.map(row => row.client)].filter(Boolean));
    const namedMap = new Map(devices.filter(device => device.ip && device.online).map(device => [device.ip, device]));
    const list = [...new Set([...sources, ...namedMap.keys(), ...(selectedIp ? [selectedIp] : [])])]
      .filter(ip => `${ip} ${namedMap.get(ip)?.name || ''} ${namedMap.get(ip)?.mac || ''}`.toLowerCase().includes(term))
      .sort((a, b) => Number(sources.has(b)) - Number(sources.has(a)) || a.localeCompare(b, 'en', { numeric: true }));
    return { ips: list, named: namedMap };
  }, [rows, queries, devices, selectedIp, term]);

  const ip = ips.includes(selectedIp) ? selectedIp : ips[0];
  const device = ip ? named.get(ip) : undefined;

  const activeRows = useMemo(() => rows.filter(row => row.client === ip), [rows, ip]);
  const groupedConnections = useMemo(() => {
    const filtered = detailTerm
      ? activeRows.filter(row => [row.domain, row.rule, ...row.path].join(' ').toLowerCase().includes(detailTerm))
      : activeRows;
    return groupBy(filtered, row => `${row.domain}\u0000${row.path.join('>')}\u0000${row.rule}`)
      .map(([key, items]) => ({ key, items, totalRate: rate(items) }))
      .sort((a, b) => (b.totalRate ?? -1) - (a.totalRate ?? -1) || b.items.length - a.items.length);
  }, [activeRows, detailTerm]);

  const records = useMemo(() => {
    const list = queries.filter(q => q.client === ip && (!detailTerm || q.domain.toLowerCase().includes(detailTerm)));
    return groupBy(list, q => q.domain);
  }, [queries, ip, detailTerm]);

  function trace(domain: string) {
    if (full) exit();
    onTrace(domain, ip);
  }

  async function saveDeviceName() {
    if (!device?.key || !onRenameDevice || !nameDraft.trim() || savingName) return;
    setSavingName(true);
    try {
      if (await onRenameDevice(device.key, nameDraft.trim()) === false) return;
      setEditingName(false);
    } finally {
      setSavingName(false);
    }
  }

  const uniqueDomainsCount = useMemo(
    () => new Set(activeRows.map(row => row.domain).filter(Boolean)).size,
    [activeRows],
  );

  return (
    <section ref={panel} className={s.explorer} data-paused={paused}>
      {/* 经典大盘标题头（在 V2 [data-netdash-tools] 下由 CSS 隐藏，避免与顶栏重复） */}
      <header className={s.legacyHeader}>
        <h2>设备视角</h2>
        <div className={s.legacyTools}>
          <span className={s.sampleStamp}>{paused ? '已暂停' : data ? clock(data.sampledAt) : '采样中'}</span>
          <button type="button" onClick={() => setPaused(value => !value)} disabled={!data}>
            {paused ? <Play size={14} /> : <Pause size={14} />}
            {paused ? '继续' : '暂停'}
          </button>
          <button type="button" onClick={refresh} disabled={refreshing}>
            <RefreshCw size={14} className={refreshing ? s.spin : undefined} />
            刷新
          </button>
          <button type="button" onClick={() => void toggleFull()}>
            {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            {full ? '退出全屏' : '全屏'}
          </button>
        </div>
      </header>

      {/* V2 主工具栏（44px 单条细线工具栏）/ 经典版二级搜索条 */}
      <div className={s.toolbar}>
        <div className={s.searchGroup}>
          <label className={`u5-search ${s.searchField}`}>
            <Search size={14} aria-hidden="true" />
            <input
              data-inset-input
              data-1p-ignore
              aria-label="筛选设备"
              placeholder="搜索设备名 / IP / MAC"
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          </label>
          <label className={`u5-search ${s.searchField}`}>
            <Search size={14} aria-hidden="true" />
            <input
              data-inset-input
              data-1p-ignore
              aria-label="过滤连接与 DNS"
              placeholder="过滤当前设备的域名 / 规则 / 路径"
              type="search"
              value={detailFilter}
              onChange={event => setDetailFilter(event.target.value)}
            />
          </label>
        </div>

        <div className={s.toolbarRight}>
          {data?.mihomo && (
            <span className={s.liveMetrics}>
              <b>{activeRows.length}</b> 连接
              <span className={s.metricSep}>·</span>
              <b>{uniqueDomainsCount}</b> 域名
              <span className={s.metricSep}>·</span>
              <b>{speed(rate(activeRows))}</b>
            </span>
          )}
          <div className={s.v2Tools}>
            <span className={s.sampleStamp}>{paused ? '已暂停' : data ? clock(data.sampledAt) : '采样中'}</span>
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              onClick={() => setPaused(value => !value)}
              disabled={!data}
            >
              {paused ? <Play size={13} /> : <Pause size={13} />}
              {paused ? '继续' : '暂停'}
            </button>
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              onClick={refresh}
              disabled={refreshing}
              title="立即刷新实时连接与 DNS"
            >
              <RefreshCw size={13} className={refreshing ? s.spin : undefined} />
              刷新
            </button>
            <button
              type="button"
              className="u5-btn u5-btn-secondary u5-btn-icon"
              onClick={() => void toggleFull()}
              title={full ? '退出全屏' : '全屏'}
              aria-label={full ? '退出全屏' : '全屏'}
            >
              {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        </div>
      </div>

      {(error || screenError) && <p className={s.alert} role="alert">{error || screenError}</p>}
      {data && !data.mihomo && <p className={s.alert} role="alert">Mihomo 连接不可用，请检查路由器控制器与访问权限。</p>}
      {data && !data.dns && <p className={s.alert} role="alert">未读取到 AdGuard Home 查询日志。</p>}

      {data && (
        <div className={s.deviceLayout}>
          {/* 左栏：设备列表 */}
          <aside className={s.clientsPane} aria-label="局域网设备列表">
            <div className={s.paneHead}>
              <span className="u5-sec-title">局域网设备</span>
              <span className={`u5-badge ${s.countBadge}`}>{ips.length}</span>
            </div>
            <div className={`u5-pane-scroll ${s.clients}`}>
              {ips.map(client => {
                const itemDevice = named.get(client);
                return (
                  <button
                    key={client}
                    type="button"
                    className={s.clientItem}
                    aria-pressed={client === ip}
                    onClick={() => { setEditingName(false); onSelect(client); }}
                  >
                    <Monitor size={15} aria-hidden="true" />
                    <span className={s.clientMeta}>
                      <b>{itemDevice?.name || client}</b>
                      <small className="u5-mono">{itemDevice ? client : '日志来源'}</small>
                    </span>
                  </button>
                );
              })}
              {!ip && <p className={s.emptyText}>没有匹配的设备</p>}
            </div>
          </aside>

          {/* 中右工作区：选中设备概览 + 活跃连接 / 近期 DNS 双栏 */}
          {ip && (
            <div className={s.activity}>
              <div className={s.deviceHead}>
                <div className={s.deviceTitleRow}>
                  {editingName ? (
                    <span className={s.renameForm}>
                      <input
                        type="text"
                        className={`u5-input ${s.renameInput}`}
                        value={nameDraft}
                        maxLength={80}
                        onChange={(e) => setNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveDeviceName();
                          if (e.key === 'Escape') setEditingName(false);
                        }}
                        autoFocus
                      />
                      <button
                        type="button"
                        className="u5-btn u5-btn-primary u5-btn-icon"
                        onClick={() => void saveDeviceName()}
                        disabled={savingName}
                        title="保存名称"
                        aria-label="保存名称"
                      >
                        <Check size={14} />
                      </button>
                      <button
                        type="button"
                        className="u5-btn u5-btn-secondary u5-btn-icon"
                        onClick={() => setEditingName(false)}
                        title="取消"
                        aria-label="取消"
                      >
                        <X size={14} />
                      </button>
                    </span>
                  ) : (
                    <>
                      <h3 className={`u5-sec-title ${s.deviceName}`}>{device?.name || ip}</h3>
                      {canEdit && device?.key && onRenameDevice && (
                        <button
                          type="button"
                          className="u5-btn u5-btn-ghost u5-btn-icon"
                          onClick={() => { setNameDraft(device.name); setEditingName(true); }}
                          title="修改设备名称"
                          aria-label="修改设备名称"
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                      {canEdit && onOpenLimits && (
                        <button
                          type="button"
                          className="u5-btn u5-btn-secondary"
                          onClick={() => { if (full) exit(); onOpenLimits(); }}
                          title="配置该设备限速与连接策略"
                        >
                          <Gauge size={13} />
                          限速策略
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className={s.deviceStats}>
                  {device && (
                    <span className={`u5-mono ${s.deviceInfo}`}>
                      {ip}
                      {device.mac ? ` · ${device.mac}` : ''}
                      <span className={s.rateDown}>↓ {speed(device.inSpeed)}</span>
                      <span className={s.rateUp}>↑ {speed(device.outSpeed)}</span>
                    </span>
                  )}
                  <span className={`u5-badge ${s.countBadge}`}>
                    {!data.mihomo ? '连接表不可用' : activeRows.length ? `${activeRows.length} 条活跃` : '暂无活跃连接'}
                  </span>
                </div>
              </div>

              <div className={s.columns}>
                <div className={s.rail}>
                  <div className={s.paneHead}>
                    <span className={`u5-sec-title ${s.railTitle}`}>
                      <Network size={14} aria-hidden="true" />
                      活跃连接
                    </span>
                    <span className={`u5-badge ${s.countBadge}`}>
                      {groupedConnections.length} 组 / {activeRows.length} 条
                    </span>
                  </div>
                  <div className={`u5-pane-scroll ${s.rows}`}>
                    {groupedConnections.map(({ key, items, totalRate }) => (
                      <button
                        key={key}
                        type="button"
                        className={s.rowBtn}
                        disabled={!items[0].domain}
                        onClick={() => trace(items[0].domain)}
                      >
                        <span className={s.rowTop}>
                          <b>{items[0].domain || '纯 IP 连接'}</b>
                          <small className="u5-mono">{speed(totalRate)}</small>
                        </span>
                        <span className={s.rowSub}>
                          <span className={s.rowPath}>{items[0].path.join(' → ') || '未报告路径'}</span>
                          <span className={`u5-badge ${s.ruleBadge}`}>
                            {items[0].rule}{items.length > 1 ? ` · ×${items.length}` : ''}
                          </span>
                        </span>
                      </button>
                    ))}
                    {!groupedConnections.length && <p className={s.emptyText}>未捕获匹配的 Mihomo 活跃连接</p>}
                  </div>
                </div>

                <div className={s.rail}>
                  <div className={s.paneHead}>
                    <span className="u5-sec-title">近期 DNS</span>
                    <span className={`u5-badge ${s.countBadge}`}>{records.length} 个域名</span>
                  </div>
                  <div className={`u5-pane-scroll ${s.rows}`}>
                    {records.map(([domain, items]) => (
                      <button
                        key={domain}
                        type="button"
                        className={s.rowBtn}
                        onClick={() => trace(domain)}
                      >
                        <span className={s.rowTop}>
                          <b>{domain}</b>
                          <small className="u5-mono">× {items.length}</small>
                        </span>
                        <span className={s.rowSub}>
                          <small className="u5-mono">{clock(items[0].time)}</small>
                          <span className={`u5-badge ${s.ruleBadge}`}>
                            {items[0].status}{items[0].cached ? ' · 缓存' : ''}
                          </span>
                        </span>
                      </button>
                    ))}
                    {!records.length && <p className={s.emptyText}>近期日志中没有匹配的查询</p>}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <footer className={s.footer}>
        按来源 IP 匹配当前连接和 ADG 最近 300 条查询。DNS 查询不代表已访问，点击域名可另做全网追踪。
      </footer>
    </section>
  );
}
