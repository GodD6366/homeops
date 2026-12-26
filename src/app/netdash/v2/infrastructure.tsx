'use client';

import {
  Container,
  ExternalLink,
  HardDrive,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Thermometer,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import DeviceCard from '@/app/netdash/v2/device-card';
import { fetchInfraOverview } from '@/app/netdash/v2/infra-overview';
import {
  emptyHostDraft,
  fetchApiJson,
  formatBytes,
  formatRate,
  pctSeverity,
  ROLE_LABELS,
  suggestionToDraft,
  tempSeverity,
  TRANSPORT_LABELS,
} from '@/app/netdash/v2/infrastructure-format';
import { HostConfigModal } from '@/app/netdash/v2/infrastructure-hosts-modal';
import s from '@/app/netdash/v2/infrastructure.module.css';

import type {
  HomeServiceCard,
  HomeServiceGroupOption,
  HomeServiceStatus,
} from '@/app/types/home-service.type';
import type {
  HostMetricsSnapshot,
  InfraHostInput,
  InfraHostPublic,
  InfraHostSuggestion,
  InfraServersOverview,
} from '@/app/types/netdash-infra.type';

interface HostsApiPayload {
  hosts: InfraHostPublic[];
  suggestions: InfraHostSuggestion[];
  encryption: { hasKey: boolean; plaintextMode: boolean; activeKeyId: string | null };
  canEdit: boolean;
  canOperateDocker: boolean;
}

interface HomeServicesPayload {
  cards: Array<HomeServiceCard & { builtIn?: boolean }>;
  groups: HomeServiceGroupOption[];
}

const BASE = '/admin/netdash/v2';
const HOST_PRIORITY = ['内置', '公网', 'SaaS'];
const UNKNOWN_HOST = '未标注主机';

function compareServiceHosts(left: string, right: string): number {
  const rankOf = (raw: string) => {
    const trimmed = raw.trim() || UNKNOWN_HOST;
    if (trimmed === UNKNOWN_HOST) return 999;
    const prefix = trimmed.replace(/\s*\d{1,3}(?:\.\d{1,3}){3}$/, '').trim() || trimmed;
    const idx = HOST_PRIORITY.indexOf(prefix);
    return idx === -1 ? 500 : idx;
  };
  return rankOf(left) - rankOf(right) || left.localeCompare(right);
}

function severityBadgeClass(level: 'ok' | 'warn' | 'danger' | 'none'): string {
  if (level === 'danger') return s.badgeBad;
  if (level === 'warn') return s.badgeWarn;
  if (level === 'ok') return s.badgeOk;
  return s.badgeNeutral;
}

function fillClass(level: 'ok' | 'warn' | 'danger' | 'none'): string {
  if (level === 'danger') return s.fillBad;
  if (level === 'warn') return s.fillWarn;
  if (level === 'ok') return s.fillOk;
  return '';
}

/** 主机监控和服务目录。容器和存储分别由 DockerV5 与 DriveV5 显示。 */
export default function Infrastructure() {
  const [hostsData, setHostsData] = useState<HostsApiPayload | null>(null);
  const [hostsError, setHostsError] = useState('');

  // 服务器监控与原服务目录
  const [samples, setSamples] = useState<InfraServersOverview[]>([]);
  const [preview, setPreview] = useState<{ hosts: HostMetricsSnapshot[]; sampledAt: number; total: number }>();
  const serversData = samples.at(-1) ?? preview;
  const request = useRef<AbortController | null>(null);
  const [serversLoading, setServersLoading] = useState(false);
  const [serversError, setServersError] = useState('');
  const [serversTab, setServersTab] = useState<'metrics' | 'catalog'>('metrics');
  const [searchQuery, setSearchQuery] = useState('');
  const [serviceCatalog, setServiceCatalog] = useState<HomeServicesPayload | null>(null);
  const [serviceStatuses, setServiceStatuses] = useState<Record<string, HomeServiceStatus>>({});

  // 选中主机与配置弹窗
  const [selectedHostId, setSelectedHostId] = useState<string>('all');
  const [hostModalOpen, setHostModalOpen] = useState(false);
  const [modalInitialDraft, setModalInitialDraft] = useState<InfraHostInput | null>(null);
  const [modalEditingHost, setModalEditingHost] = useState<InfraHostPublic | null>(null);

  const loadHosts = useCallback(async () => {
    try {
      const payload = await fetchApiJson<HostsApiPayload>('/api/netdash/infra/hosts');
      setHostsData(payload);
      setHostsError('');
    } catch (err) {
      setHostsError(err instanceof Error ? err.message : '读取主机配置失败');
    }
  }, []);

  const loadServiceCatalog = useCallback(async () => {
    try {
      const [servicesRes, statusRes] = await Promise.allSettled([
        fetch('/api/v1/admin/home/services', { cache: 'no-store' }),
        fetch('/api/home/status', { cache: 'no-store' }),
      ]);
      if (servicesRes.status === 'fulfilled' && servicesRes.value.ok) {
        const json = (await servicesRes.value.json()) as { data?: HomeServicesPayload };
        if (json.data) setServiceCatalog(json.data);
      }
      if (statusRes.status === 'fulfilled' && statusRes.value.ok) {
        const json = (await statusRes.value.json()) as { data?: { statuses?: HomeServiceStatus[] } };
        if (json.data?.statuses) {
          setServiceStatuses(Object.fromEntries(json.data.statuses.map((item) => [item.id, item])));
        }
      }
    } catch {
      // 非管理员会话无 admin:settings 时静默降级，仅展示服务器监控
    }
  }, []);

  const loadSectionData = useCallback(async (forceRefresh = false, initial = false) => {
    if (request.current && !forceRefresh) return;
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    const suffix = forceRefresh ? '?refresh=1' : '';
    setServersLoading(true);
    setServersError('');
    try {
      const url = `/api/netdash/infra/servers${suffix}`;
      const data = initial
        ? await fetchInfraOverview<HostMetricsSnapshot, InfraServersOverview>(url, current.signal, (partial) => {
          if (!current.signal.aborted) setPreview(partial);
        })
        : await fetchApiJson<InfraServersOverview>(url, { signal: current.signal });
      if (current.signal.aborted) return;
      setPreview(undefined);
      setSamples((previous) => {
        const last = previous.at(-1);
        if (!last || data.sampledAt - last.sampledAt > 60_000) return [data];
        return [...previous.slice(-23), data];
      });
      setSelectedHostId((id) => (id === 'all' || data.hosts.some((h) => h.hostId === id) ? id : 'all'));
    } catch (err) {
      if (current.signal.aborted) return;
      setServersError(err instanceof Error ? err.message : '读取服务器监控数据失败');
    } finally {
      if (request.current === current) {
        request.current = null;
        setServersLoading(false);
      }
    }
  }, []);

  // 从 URL 读取 ?host= 定位主机，并触发当前板块数据采集
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const hostParam = new URLSearchParams(window.location.search).get('host')?.trim();
      setSelectedHostId(hostParam || 'all');
      void loadHosts();
      void loadSectionData(false, true);
      void loadServiceCatalog();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [loadHosts, loadSectionData, loadServiceCatalog]);

  // 只在可见的设备页采样，慢请求未结束时跳过下一轮。
  useEffect(() => {
    if (serversTab !== 'metrics' || hostModalOpen) return;
    const sample = () => {
      if (!document.hidden) void loadSectionData();
    };
    const timer = window.setInterval(sample, 15_000);
    document.addEventListener('visibilitychange', sample);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sample);
    };
  }, [serversTab, hostModalOpen, loadSectionData]);

  const history = useMemo(() => {
    const series = new Map<string, HostMetricsSnapshot[]>();
    for (const sample of samples) {
      for (const snap of sample.hosts) {
        const previous = series.get(snap.hostId) ?? [];
        if (previous.at(-1)?.sampledAt !== snap.sampledAt) previous.push(snap);
        series.set(snap.hostId, previous);
      }
    }
    return series;
  }, [samples]);

  const hosts = useMemo(() => hostsData?.hosts ?? [], [hostsData]);
  const suggestions = useMemo(() => hostsData?.suggestions ?? [], [hostsData]);
  const canEdit = Boolean(hostsData?.canEdit);

  const serviceHostTags = useMemo(() => {
    const tags = new Set<string>();
    for (const card of serviceCatalog?.cards ?? []) {
      if (card.host?.trim()) tags.add(card.host.trim());
    }
    for (const item of suggestions) {
      if (item.serviceHostTag) tags.add(item.serviceHostTag);
    }
    return [...tags].sort(compareServiceHosts);
  }, [serviceCatalog, suggestions]);

  function openHostManager(options?: { draft?: InfraHostInput; editHost?: InfraHostPublic }) {
    setModalInitialDraft(options?.draft ?? null);
    setModalEditingHost(options?.editHost ?? null);
    setHostModalOpen(true);
  }

  /* ---------- Servers 视图计算 ---------- */

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const visibleServerSnapshots = useMemo(() => {
    const list = serversData?.hosts ?? [];
    const byHost = selectedHostId === 'all' ? list : list.filter((item) => item.hostId === selectedHostId);
    if (!normalizedQuery) return byHost;
    return byHost.filter((item) => [
      item.hostName,
      item.serviceHostTag,
      ROLE_LABELS[item.role],
      TRANSPORT_LABELS[item.transport],
      item.system?.os,
      item.system?.hostname,
      item.system?.cpuModel,
    ].some((field) => field?.toLowerCase().includes(normalizedQuery)));
  }, [serversData, selectedHostId, normalizedQuery]);

  const metricsByServiceTag = useMemo(() => {
    const map = new Map<string, HostMetricsSnapshot>();
    for (const snap of serversData?.hosts ?? []) {
      if (snap.serviceHostTag) map.set(snap.serviceHostTag.trim().toLowerCase(), snap);
    }
    return map;
  }, [serversData]);

  const servicesGroupedByHost = useMemo(() => {
    const cards = serviceCatalog?.cards ?? [];
    const grouped = new Map<string, HomeServiceCard[]>();
    for (const card of cards) {
      const tag = card.host?.trim() || UNKNOWN_HOST;
      if (normalizedQuery) {
        const matched = [tag, card.name, card.href, card.description, card.deploy]
          .some((field) => field?.toLowerCase().includes(normalizedQuery));
        if (!matched) continue;
      }
      const list = grouped.get(tag) ?? [];
      list.push(card);
      grouped.set(tag, list);
    }
    return [...grouped.entries()].sort(([a], [b]) => compareServiceHosts(a, b));
  }, [serviceCatalog, normalizedQuery]);

  const serversKpi = useMemo(() => {
    const list = serversData?.hosts ?? [];
    const online = list.filter((item) => item.online);
    const cpuVals = online.map((item) => item.cpu.usagePct).filter((v): v is number => v !== null);
    const avgCpu = cpuVals.length > 0 ? cpuVals.reduce((a, b) => a + b, 0) / cpuVals.length : null;
    const totalMem = online.reduce((sum, item) => sum + (item.memory.totalBytes ?? 0), 0);
    const usedMem = online.reduce((sum, item) => sum + (item.memory.usedBytes ?? 0), 0);
    const temps = online.map((item) => item.maxTempC).filter((v): v is number => v !== null);
    const maxTemp = temps.length > 0 ? Math.max(...temps) : null;
    const probedCards = (serviceCatalog?.cards ?? []).filter((card) => card.probePath && serviceStatuses[card.id]);
    const onlineServices = probedCards.filter((card) => serviceStatuses[card.id]?.ok).length;
    return {
      onlineCount: online.length,
      totalCount: list.length,
      avgCpu,
      memPct: totalMem > 0 ? (usedMem / totalMem) * 100 : null,
      maxTemp,
      onlineServices,
      probedServices: probedCards.length,
    };
  }, [serversData, serviceCatalog, serviceStatuses]);

  const renderEmptyHostsPrompt = (label: string) => (
    <div className={`u5-panel ${s.emptyCard}`}>
      <p>当前尚未配置支持「{label}」的主机节点</p>
      <small>
        所有指标均来自真实设备，不展示模拟数据。请通过 SSH（支持主机密钥指纹校验）、本机、Proxmox API 或 OpenWrt ubus 添加主机。
      </small>
      {canEdit && (
        <div className={s.toolbarRight}>
          <button type="button" className="u5-btn u5-btn-primary" onClick={() => openHostManager({ draft: emptyHostDraft() })}>
            <Plus size={13} aria-hidden="true" />
            新增监控主机
          </button>
          {suggestions.some((item) => !item.alreadyConfigured) && (
            <button type="button" className="u5-btn u5-btn-secondary" onClick={() => openHostManager()}>
              从现有服务目录导入（{suggestions.filter((item) => !item.alreadyConfigured).length}）
            </button>
          )}
        </div>
      )}
    </div>
  );

  const serverList = serversData?.hosts ?? [];

  return (
    <div className={s.root}>
      {hostsError && <div className="u5-alert u5-alert-bad" role="alert"><span>{hostsError}</span></div>}

      {/* 单行紧凑状态说明与 28px 工具栏 */}
      <div className={s.toolbar}>
        <div className={s.toolbarLeft}>
          <div className="u5-capsule-seg" role="tablist" aria-label="服务器视图切换">
            <button
              type="button"
              role="tab"
              className={serversTab === 'metrics' ? 'on' : ''}
              aria-selected={serversTab === 'metrics'}
              onClick={() => setServersTab('metrics')}
            >
              主机监控
            </button>
            <button
              type="button"
              role="tab"
              className={serversTab === 'catalog' ? 'on' : ''}
              aria-selected={serversTab === 'catalog'}
              onClick={() => setServersTab('catalog')}
            >
              服务目录
            </button>
          </div>
          <p className={`${s.statusText} u5-mono`} role="status">
            {preview && `预览 ${preview.hosts.length}/${preview.total} 台 · ${serversLoading ? '更新中' : '更新未完成'} · `}
            {serversData ? `采样于 ${new Date(serversData.sampledAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '等待采样'}
          </p>
        </div>

        <div className={s.toolbarRight}>
          <label className={`u5-search ${s.searchBox}`}>
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label={serversTab === 'metrics' ? '搜索主机' : '搜索服务'}
              placeholder={serversTab === 'metrics' ? '搜索主机 / 系统 / 标签' : '搜索服务 / 主机 / 地址'}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </label>
          <button type="button" className="u5-btn u5-btn-secondary" onClick={() => openHostManager()}>
            <Settings2 size={13} aria-hidden="true" />
            主机接入管理
          </button>
          {canEdit && (
            <button
              type="button"
              className="u5-btn u5-btn-primary"
              onClick={() => openHostManager({ draft: emptyHostDraft() })}
            >
              <Plus size={13} aria-hidden="true" />
              新增主机
            </button>
          )}
          <button
            type="button"
            className="u5-btn u5-btn-secondary"
            aria-label="立即刷新"
            disabled={serversLoading}
            onClick={() => {
              void loadSectionData(true);
              void loadServiceCatalog();
            }}
          >
            <RefreshCw size={13} className={serversLoading ? s.spinning : undefined} aria-hidden="true" />
            <span className={s.refreshText}>刷新</span>
          </button>
        </div>
      </div>

      {serversError && <div className="u5-alert u5-alert-bad" role="alert"><span>{serversError}</span></div>}

      {/* 5 格扁平指标概览条 */}
      <section className={s.kpiGrid} aria-label="服务器概览指标">
        <div className={`u5-panel ${s.kpiCard} ${serversKpi.onlineCount > 0 ? s.toneOk : ''}`}>
          <span>在线主机</span>
          <strong>{serversData ? `${serversKpi.onlineCount} / ${serversKpi.totalCount}` : '—'}</strong>
        </div>
        <div className={`u5-panel ${s.kpiCard} ${serversKpi.avgCpu !== null && serversKpi.avgCpu >= 80 ? s.toneWarn : s.toneBlue}`}>
          <span>平均 CPU</span>
          <strong>{serversKpi.avgCpu !== null ? `${serversKpi.avgCpu.toFixed(1)}%` : '—'}</strong>
        </div>
        <div className={`u5-panel ${s.kpiCard} ${serversKpi.memPct !== null && serversKpi.memPct >= 85 ? s.toneBad : ''}`}>
          <span>内存占用</span>
          <strong>{serversKpi.memPct !== null ? `${serversKpi.memPct.toFixed(1)}%` : '—'}</strong>
        </div>
        <div className={`u5-panel ${s.kpiCard} ${serversKpi.maxTemp !== null && serversKpi.maxTemp >= 70 ? s.toneBad : ''}`}>
          <span>最高温度</span>
          <strong>{serversKpi.maxTemp !== null ? `${serversKpi.maxTemp.toFixed(1)} °C` : '—'}</strong>
        </div>
        <div className={`u5-panel ${s.kpiCard}`}>
          <span>服务在线</span>
          <strong>{serversKpi.probedServices > 0 ? `${serversKpi.onlineServices} / ${serversKpi.probedServices}` : '—'}</strong>
        </div>
      </section>

      {/* 主机筛选（.u5-capsule-seg / 超过 8 台回退 .u5-select） */}
      {serversTab === 'metrics' && serverList.length > 1 && (
        <div className={s.filterRow}>
          {serverList.length <= 8 ? (
            <div className={s.segScroll}>
              <div className="u5-capsule-seg" role="group" aria-label="按主机筛选">
                <button
                  type="button"
                  className={selectedHostId === 'all' ? 'on' : ''}
                  aria-pressed={selectedHostId === 'all'}
                  onClick={() => setSelectedHostId('all')}
                >
                  全部主机
                </button>
                {serverList.map((host) => (
                  <button
                    key={host.hostId}
                    type="button"
                    className={selectedHostId === host.hostId ? 'on' : ''}
                    aria-pressed={selectedHostId === host.hostId}
                    onClick={() => setSelectedHostId(host.hostId)}
                  >
                    {host.hostName}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <select
              className="u5-select"
              aria-label="筛选主机"
              value={selectedHostId}
              onChange={(event) => setSelectedHostId(event.target.value)}
            >
              <option value="all">全部主机（{serverList.length}）</option>
              {serverList.map((host) => (
                <option key={host.hostId} value={host.hostId}>{host.hostName}</option>
              ))}
            </select>
          )}
        </div>
      )}

      {serversTab === 'metrics' ? (
        <>
          {!serversData ? (
            !serversError && (
              <div className={s.serverGrid} role="status" aria-label="正在读取主机指标">
                {Array.from({ length: Math.min(hosts.length || 6, 12) }, (_, i) => (
                  <div key={i} className={s.placeholder} />
                ))}
              </div>
            )
          ) : preview && visibleServerSnapshots.length === 0 ? (
            <div className="u5-alert u5-alert-info" role="status">
              <span>{serversLoading ? '正在读取所选主机…' : '所选主机暂无采样'}</span>
            </div>
          ) : serverList.length === 0 ? (
            renderEmptyHostsPrompt('服务器监控')
          ) : visibleServerSnapshots.length === 0 ? (
            <div className={`u5-panel ${s.emptyCard}`}>
              <p>没有匹配的主机节点</p>
              <small>请调整主机筛选或清空搜索关键词。</small>
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                onClick={() => {
                  setSelectedHostId('all');
                  setSearchQuery('');
                }}
              >
                重置筛选
              </button>
            </div>
          ) : (
            <div className={s.serverGrid}>
              {visibleServerSnapshots.map((host) => {
                const configObj = hosts.find((item) => item.id === host.hostId);
                const linkedCards = host.serviceHostTag
                  ? (serviceCatalog?.cards ?? []).filter(
                    (card) => (card.host ?? '').trim().toLowerCase() === host.serviceHostTag.trim().toLowerCase(),
                  )
                  : [];
                const loadHigh = Boolean(host.cpu.cores && host.cpu.load1 !== null && host.cpu.load1 > host.cpu.cores);
                return (
                  <DeviceCard key={host.hostId} host={host} history={history.get(host.hostId) ?? [host]}>
                    <div className={s.serverTitleRow}>
                      <span className={`u5-badge ${s.badgeBlue}`}>{ROLE_LABELS[host.role]}</span>
                      <span className={`u5-badge ${s.badgeNeutral}`}>{TRANSPORT_LABELS[host.transport]}</span>
                      {host.latencyMs !== null && (
                        <span className={`u5-badge ${s.badgeNeutral} u5-mono`}>耗时 {host.latencyMs} ms</span>
                      )}
                    </div>

                    {host.online && (
                      <>
                        <dl className={s.detailTiles}>
                          <div className={`u5-tile-soft ${s.detailTile} ${s.detailTileWide}`}>
                            <dt>系统</dt>
                            <dd>{host.system?.os} · {host.system?.kernel || host.system?.arch || host.system?.hostname}</dd>
                          </div>
                          {host.system?.cpuModel && (
                            <div className={`u5-tile-soft ${s.detailTile} ${s.detailTileWide}`}>
                              <dt>处理器</dt>
                              <dd>{host.system.cpuModel}</dd>
                            </div>
                          )}
                          <div className={`u5-tile-soft ${s.detailTile}`}>
                            <dt>负载 1 / 5 / 15m</dt>
                            <dd className={loadHigh ? s.inlineError : undefined}>
                              {[host.cpu.load1, host.cpu.load5, host.cpu.load15].map((x) => x ?? '—').join(' / ')}
                            </dd>
                          </div>
                          <div className={`u5-tile-soft ${s.detailTile}`}>
                            <dt>内存</dt>
                            <dd>{formatBytes(host.memory.usedBytes)} / {formatBytes(host.memory.totalBytes)}</dd>
                          </div>
                          {!!host.memory.swapTotalBytes && (
                            <div className={`u5-tile-soft ${s.detailTile}`}>
                              <dt>交换空间</dt>
                              <dd>{formatBytes(host.memory.swapUsedBytes)} / {formatBytes(host.memory.swapTotalBytes)}</dd>
                            </div>
                          )}
                          {host.network.rxBytesPerSec !== null && (
                            <div className={`u5-tile-soft ${s.detailTile}`}>
                              <dt>网络收发</dt>
                              <dd>↓ {formatRate(host.network.rxBytesPerSec)} · ↑ {formatRate(host.network.txBytesPerSec)}</dd>
                            </div>
                          )}
                          {host.diskIo && (
                            <div className={`u5-tile-soft ${s.detailTile}`}>
                              <dt>磁盘读写</dt>
                              <dd>{formatRate(host.diskIo.readBytesPerSec)} / {formatRate(host.diskIo.writeBytesPerSec)}</dd>
                            </div>
                          )}
                          {host.proxmox && (
                            <div className={`u5-tile-soft ${s.detailTile}`}>
                              <dt>虚拟化实例</dt>
                              <dd>VM {host.proxmox.vmsRunning}/{host.proxmox.vmsTotal} · LXC {host.proxmox.lxcRunning}/{host.proxmox.lxcTotal}</dd>
                            </div>
                          )}
                        </dl>

                        {host.temperatures.length > 0 && (
                          <div className={s.sensorRow}>
                            {host.temperatures.slice(0, 5).map((sensor) => (
                              <span
                                key={`${sensor.sensor}-${sensor.label}`}
                                className={`u5-badge ${severityBadgeClass(tempSeverity(sensor.tempC))} u5-mono`}
                              >
                                <Thermometer size={11} aria-hidden="true" />
                                {sensor.label} {sensor.tempC.toFixed(1)}°C
                              </span>
                            ))}
                          </div>
                        )}

                        {host.filesystems.length > 0 && (
                          <div className={s.fsList}>
                            {host.filesystems.map((fs) => (
                              <div key={fs.mount} className={`u5-tile-soft ${s.fsRow}`}>
                                <code title={`${fs.device} (${fs.fsType})`}>{fs.mount}</code>
                                <span>
                                  {formatBytes(fs.usedBytes)} / {formatBytes(fs.totalBytes)} ({fs.usedPct}%)
                                </span>
                                <div className={s.progressTrack}>
                                  <i
                                    className={`${s.progressFill} ${fillClass(pctSeverity(fs.usedPct))}`}
                                    style={{ width: `${Math.min(100, fs.usedPct)}%` }}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </>
                    )}

                    {linkedCards.length > 0 && (
                      <div className={s.linkedServices}>
                        <div className={s.linkedServicesHead}>
                          <span>关联首页服务（{linkedCards.length}）</span>
                          <span>{host.serviceHostTag}</span>
                        </div>
                        <div className={s.linkedServicePills}>
                          {linkedCards.map((card) => {
                            const st = serviceStatuses[card.id];
                            return (
                              <a
                                key={card.id}
                                href={card.href}
                                target="_blank"
                                rel="noreferrer"
                                className={`u5-tile-soft ${s.servicePill}`}
                                title={st ? (st.ok ? `在线 ${st.latencyMs ?? ''}ms` : '不可用') : card.href}
                              >
                                <span
                                  className={`${s.statusDot} ${st ? (st.ok ? s.dotOnline : s.dotOffline) : s.dotIdle}`}
                                  aria-hidden="true"
                                />
                                {card.name}
                                <ExternalLink size={10} aria-hidden="true" />
                              </a>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <footer className={s.cardFooter}>
                      <div className={s.cardFooterLinks}>
                        {host.capabilities.docker && (
                          <Link href={`${BASE}/docker?host=${encodeURIComponent(host.hostId)}`} className="u5-btn u5-btn-secondary">
                            <Container size={12} aria-hidden="true" />
                            容器管理
                          </Link>
                        )}
                        {host.capabilities.drive && (
                          <Link href={`${BASE}/drive?host=${encodeURIComponent(host.hostId)}`} className="u5-btn u5-btn-secondary">
                            <HardDrive size={12} aria-hidden="true" />
                            存储监测
                          </Link>
                        )}
                      </div>
                      {canEdit && configObj && (
                        <button
                          type="button"
                          className="u5-btn u5-btn-secondary"
                          onClick={() => openHostManager({ editHost: configObj })}
                        >
                          编辑主机
                        </button>
                      )}
                    </footer>
                  </DeviceCard>
                );
              })}
            </div>
          )}
        </>
      ) : (
        /* 复用原服务分组与服务器视角 */
        <div className={s.container}>
          {!serviceCatalog ? (
            <div className={`u5-panel ${s.emptyCard}`}>
              <p>当前会话无法读取完整服务目录（需要管理员权限）</p>
              <Link href="/servers" className="u5-btn u5-btn-secondary">查看服务目录</Link>
            </div>
          ) : (
            <>
              <section className={`u5-panel ${s.panelCard}`}>
                <div className={s.panelCardHead}>
                  <h2 className={`u5-sec-title ${s.panelCardTitle}`}>
                    <Layers size={14} aria-hidden="true" />
                    首页服务分组（{serviceCatalog.groups.length}）
                  </h2>
                  <Link href="/servers" className="u5-btn u5-btn-secondary">
                    编辑服务与分组
                    <ExternalLink size={12} aria-hidden="true" />
                  </Link>
                </div>
                <div className={s.groupCards}>
                  {serviceCatalog.groups.map((group) => {
                    const inGroup = serviceCatalog.cards.filter((card) => card.group === group.id);
                    const shown = inGroup.filter((card) => card.enabled).length;
                    return (
                      <div key={group.id} className={`u5-tile-soft ${s.groupCard}`}>
                        <strong>{group.label}</strong>
                        {group.short && <small>{group.short}</small>}
                        <small className="u5-mono">{shown} / {inGroup.length} 个服务展示在首页</small>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className={`u5-panel ${s.panelCard}`}>
                <div className={s.panelCardHead}>
                  <h2 className={`u5-sec-title ${s.panelCardTitle}`}>
                    <Server size={14} aria-hidden="true" />
                    按主机分组的服务器视角
                  </h2>
                  <span className={s.helpText}>已接入主机监控的节点自动叠加实时 CPU / 内存 / 温度</span>
                </div>

                {servicesGroupedByHost.length === 0 ? (
                  <p className={s.helpText}>没有匹配的服务条目</p>
                ) : servicesGroupedByHost.map(([hostTag, cards]) => {
                  const live = metricsByServiceTag.get(hostTag.toLowerCase());
                  const matchedSuggestion = suggestions.find(
                    (item) => item.serviceHostTag.toLowerCase() === hostTag.toLowerCase(),
                  );
                  return (
                    <div key={hostTag} className={s.serviceHostBlock}>
                      <header className={s.serviceHostHead}>
                        <div className={s.serviceHostTitle}>
                          <strong>{hostTag}</strong>
                          <span className={`u5-badge ${s.badgeNeutral} u5-mono`}>{cards.length} 个服务</span>
                          {live && live.online && (
                            <>
                              {live.cpu.usagePct !== null && (
                                <span className={`u5-badge ${s.badgeBlue} u5-mono`}>CPU {live.cpu.usagePct.toFixed(0)}%</span>
                              )}
                              {live.memory.usedPct !== null && (
                                <span className={`u5-badge ${s.badgeBlue} u5-mono`}>内存 {live.memory.usedPct.toFixed(0)}%</span>
                              )}
                              {live.maxTempC !== null && (
                                <span className={`u5-badge ${severityBadgeClass(tempSeverity(live.maxTempC))} u5-mono`}>
                                  {live.maxTempC.toFixed(0)}°C
                                </span>
                              )}
                            </>
                          )}
                          {live && !live.online && <span className={`u5-badge ${s.badgeBad}`}>监控离线</span>}
                        </div>
                        {!live && canEdit && matchedSuggestion && !matchedSuggestion.alreadyConfigured && (
                          <button
                            type="button"
                            className="u5-btn u5-btn-secondary"
                            onClick={() => openHostManager({
                              draft: suggestionToDraft(matchedSuggestion),
                            })}
                          >
                            <Plus size={12} aria-hidden="true" />
                            接入主机监控
                          </button>
                        )}
                      </header>

                      <div className={s.tableScroll}>
                        <table className="u5-table">
                          <thead>
                            <tr>
                              <th>服务名称</th>
                              <th>访问地址</th>
                              <th>说明</th>
                              <th>状态</th>
                            </tr>
                          </thead>
                          <tbody>
                            {cards.map((card) => {
                              const st = serviceStatuses[card.id];
                              return (
                                <tr key={card.id}>
                                  <td>
                                    <span className={s.serviceNameCell}>
                                      <span
                                        className={`${s.statusDot} ${st ? (st.ok ? s.dotOnline : s.dotOffline) : s.dotIdle}`}
                                        role="img"
                                        aria-label={st ? (st.ok ? '在线' : '不可用') : '未探活'}
                                      />
                                      <span>{card.name}</span>
                                      {card.deploy && <span className={`u5-badge ${s.badgeNeutral}`}>{card.deploy}</span>}
                                    </span>
                                  </td>
                                  <td>
                                    <a href={card.href} target="_blank" rel="noreferrer" className={s.serviceUrlLink}>
                                      {card.href}
                                      <ExternalLink size={10} aria-hidden="true" />
                                    </a>
                                  </td>
                                  <td className={s.mutedCell}>{card.description || '—'}</td>
                                  <td>
                                    <span className={`u5-badge ${card.enabled ? s.badgeOk : s.badgeNeutral}`}>
                                      {card.enabled ? '首页展示' : '已隐藏'}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </section>
            </>
          )}
        </div>
      )}

      {hostModalOpen && (
        <HostConfigModal
          key={`${modalEditingHost?.id ?? 'new'}:${modalInitialDraft?.name ?? 'list'}`}
          hosts={hosts}
          suggestions={suggestions}
          serviceHostTags={serviceHostTags}
          encryption={hostsData?.encryption ?? null}
          canEdit={canEdit}
          initialDraft={modalInitialDraft}
          initialEditingHost={modalEditingHost}
          onClose={() => {
            setHostModalOpen(false);
            setModalInitialDraft(null);
            setModalEditingHost(null);
          }}
          onSaved={async () => {
            await loadHosts();
            await loadSectionData(true);
          }}
        />
      )}
    </div>
  );
}
