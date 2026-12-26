'use client';

import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  Filter,
  Globe2,
  Laptop,
  ListChecks,
  Plus,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Undo2,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import { CHINADNS_SYNC_EVENT } from '@/app/netdash/chinadns-panel';
import s from '@/app/netdash/v2/dns-settings.module.css';

import type { FormEvent } from 'react';
import type {
  AdGuardDashboard,
  AdGuardRankItem,
  AdGuardStats,
} from '@/app/server/netdash-adguard.server';
import type {
  AdGuardCheckHostResult,
  AdGuardClientItem,
  AdGuardFilterItem,
  AdGuardQueryLogItem,
  AdGuardQueryLogPage,
  AdGuardQueryLogStatusFilter,
  AdGuardSettingsSnapshot,
  AdGuardUpstreamMode,
  AdGuardUpstreamSettings,
  AdGuardUpstreamTestResult,
} from '@/app/server/netdash-adguard-admin.server';
import type {
  ChinaDnsDomainCheck,
  ChinaDnsManagedDomain,
  ChinaDnsOverview,
  ChinaDnsStatus,
} from '@/app/server/netdash-chinadns.server';
import type { SourceResult } from '@/app/server/netdash-dashboard.server';

export interface DnsSettingsProps {
  section: 'adguard' | 'chinadns';
  adguardData?: SourceResult<AdGuardDashboard>;
  canTrace?: boolean;
  onRefresh?: () => void;
}

interface ConfirmDiffItem {
  label: string;
  value: string;
}

interface ConfirmSpec {
  title: string;
  description: string;
  impact?: string;
  diff?: ConfirmDiffItem[];
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

interface RecoveryAction {
  label: string;
  onTrigger: () => void;
}

interface ApiEnvelope<T> {
  success?: boolean;
  data?: T & { message?: string };
}

const TRACE_BASE = '/admin/netdash/v2/trace';
const DEVICES_BASE = '/admin/netdash/v2/devices';

const UPSTREAM_MODE_LABELS: Record<AdGuardUpstreamMode, string> = {
  load_balance: '负载均衡（按延迟与稳定性分配）',
  parallel: '并行请求（同时查询所有上游，取最快响应）',
  fastest_addr: '最快 IP 地址（延迟探测择优）',
};

const FILTER_INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '关闭自动更新' },
  { value: 1, label: '每 1 小时' },
  { value: 12, label: '每 12 小时' },
  { value: 24, label: '每 24 小时' },
  { value: 72, label: '每 3 天' },
  { value: 168, label: '每 7 天' },
];

const QUERYLOG_STATUS_OPTIONS: Array<{ value: AdGuardQueryLogStatusFilter; label: string }> = [
  { value: 'all', label: '全部记录' },
  { value: 'filtered', label: '已过滤（拦截/重写）' },
  { value: 'blocked', label: '规则拦截' },
  { value: 'whitelisted', label: '白名单放行' },
  { value: 'rewritten', label: 'DNS 重写' },
  { value: 'blocked_safebrowsing', label: '安全浏览拦截' },
  { value: 'blocked_parental', label: '家长控制拦截' },
  { value: 'safe_search', label: '安全搜索' },
  { value: 'processed', label: '正常放行' },
];

const REASON_LABELS: Record<string, string> = {
  NotFilteredNotFound: '未命中规则',
  NotFilteredWhiteList: '白名单放行',
  NotFilteredError: '过滤错误',
  FilteredBlackList: '规则拦截',
  FilteredSafeBrowsing: '安全浏览拦截',
  FilteredParental: '家长控制拦截',
  FilteredInvalid: '无效请求拦截',
  FilteredSafeSearch: '安全搜索重写',
  FilteredBlockedService: '服务拦截',
  Rewrite: 'DNS 重写',
  RewriteEtcHosts: 'Hosts 重写',
  RewriteRule: '规则重写',
};

const CHINADNS_UPSTREAM_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:#(\d{1,5}))?$/;

function traceHref(domain: string, ip = ''): string {
  const params = new URLSearchParams(ip ? { domain, ip } : { domain });
  return `${TRACE_BASE}?${params.toString()}`;
}

function deviceHref(ip: string): string {
  return `${DEVICES_BASE}?${new URLSearchParams({ ip }).toString()}`;
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function splitTokens(text: string): string[] {
  return text.split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean);
}

function isIntegerInRange(text: string, min: number, max: number): boolean {
  return /^\d+$/.test(text.trim()) && Number(text.trim()) >= min && Number(text.trim()) <= max;
}

function isValidChinaDnsUpstream(value: string): boolean {
  const match = CHINADNS_UPSTREAM_RE.exec(value);
  if (!match) return false;
  for (const octet of match.slice(1, 5)) {
    if (Number(octet) > 255) return false;
  }
  if (match[5] !== undefined) {
    const port = Number(match[5]);
    if (port < 1 || port > 65535) return false;
  }
  return true;
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && Boolean(parsed.hostname)
      && !parsed.username
      && !parsed.password;
  } catch {
    return false;
  }
}

function normalizeDomainInput(raw: string): string | null {
  const text = raw.trim();
  if (!text || /[\s\\]/.test(text)) return null;
  try {
    const parsed = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || !host.includes('.') || /^[\d.:[\]]+$/.test(host) || host.length > 253) return null;
    if (!host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
    return host;
  } catch {
    return null;
  }
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value;
  return new Date(parsed).toLocaleString('zh-CN', { hour12: false });
}

function formatTimeShort(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return value || '—';
  return new Date(parsed).toLocaleTimeString('zh-CN', { hour12: false });
}

function formatBytesMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function shortChinaDnsVersion(version: string): string {
  return version.replace(/^ChinaDNS-NG\s+/, '').split('|')[0].trim() || version;
}

function reasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? (reason || '正常');
}

function isBlockedReason(reason: string): boolean {
  return reason.startsWith('Filtered');
}

function isAllowedReason(reason: string): boolean {
  return reason === 'NotFilteredWhiteList';
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: 'no-store',
    ...init,
    signal: init?.method && init.method !== 'GET' ? init.signal : init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000),
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === 'TimeoutError') throw new Error('读取 DNS 数据超时，请检查服务连接后重试。');
    throw error;
  });
  const body = (await response.json().catch(() => null)) as ApiEnvelope<T> | null;
  if (!response.ok || !body?.success || body.data === undefined) {
    const message = (body?.data && typeof body.data === 'object' && 'message' in body.data && typeof body.data.message === 'string')
      ? body.data.message
      : `请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return body.data;
}

function ConfirmDialog({
  spec,
  busy,
  onClose,
}: {
  spec: ConfirmSpec | null;
  busy: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    if (spec && !element.open) {
      element.showModal();
    } else if (!spec && element.open) {
      element.close();
    }
  }, [spec]);

  return (
    <dialog
      ref={dialogRef}
      className={s.confirmDialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      {spec && (
        <div className={s.confirmBody}>
          <h2 id={titleId} className={s.confirmTitle}>{spec.title}</h2>
          <p className={s.confirmDesc}>{spec.description}</p>
          {spec.diff && spec.diff.length > 0 && (
            <dl className={`u5-tile-soft ${s.confirmDiff}`}>
              {spec.diff.map((row) => (
                <div key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {spec.impact && <div className="u5-alert u5-alert-warn">{spec.impact}</div>}
          <div className={s.confirmFooter}>
            <button type="button" className="u5-btn u5-btn-secondary" autoFocus disabled={busy} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className={spec.danger ? 'u5-btn u5-btn-danger-solid' : 'u5-btn u5-btn-primary'}
              disabled={busy}
              onClick={() => { void spec.onConfirm(); }}
            >
              {busy ? '正在执行…' : spec.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

/* ==================== AdGuard Home 统计视图子组件 ==================== */

function DnsHistoryChart({ history }: { history: AdGuardStats['history'] }) {
  const [position, setPosition] = useState<number>();
  const index = Math.min(position ?? history.queries.length - 1, history.queries.length - 1);
  const unit = { hours: '每小时', days: '每天', minutes: '每分钟' }[history.timeUnit] ?? '';
  const peak = Math.max(...history.queries, 1);
  if (!history.queries.length) return null;
  return (
    <section className={`u5-panel ${s.sectionPanel}`}>
      <div className={s.sectionHead}>
        <div className={s.sectionHeadText}>
          <h3 className="u5-sec-title">DNS 查询趋势</h3>
          <span className={s.sectionSub}>蓝色为查询总量，红色为拦截量</span>
        </div>
        <span className={`${s.historyReadout} u5-mono`}>
          查询 {history.queries[index].toLocaleString('zh-CN')} 次 · 拦截 {history.blocked[index]?.toLocaleString('zh-CN') ?? '—'} 次
        </span>
      </div>
      <div className={s.bars} style={{ columnGap: `min(2px, ${24 / history.queries.length}%)` }}>
        {history.queries.map((value, i) => {
          const blocked = history.blocked[i];
          return (
            <div key={i} data-selected={position != null && i === index}>
              <i style={{ height: `${(100 * value) / peak}%` }} />
              <b style={{ height: `${(100 * (blocked ?? 0)) / peak}%`, minHeight: blocked ? 1 : 0 }} />
            </div>
          );
        })}
        <input
          type="range"
          aria-label="查看 DNS 历史采样"
          min={0}
          max={history.queries.length - 1}
          aria-valuetext={`查询 ${history.queries[index]}，拦截 ${history.blocked[index] ?? '—'}`}
          value={index}
          onChange={(e) => setPosition(e.target.valueAsNumber)}
        />
      </div>
      <div className={s.historyFooter}>
        <span>较早</span>
        <span className="u5-mono">{unit} {index + 1}/{history.queries.length}</span>
        <span>最近</span>
      </div>
    </section>
  );
}

function AdGuardRankingCard({
  title,
  rows,
  mode,
  canTrace,
  tone = 'blue',
}: {
  title: string;
  rows: AdGuardRankItem[];
  mode: 'client' | 'domain' | 'server';
  canTrace: boolean;
  tone?: 'blue' | 'bad';
}) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  return (
    <section className={`u5-panel ${s.rankCard}`}>
      <div className={s.sectionHead}>
        <h3 className="u5-sec-title">{title}</h3>
        <span className={s.sectionSub}>次数</span>
      </div>
      {rows.length === 0 ? (
        <p className={s.empty}>当前没有记录</p>
      ) : (
        <div className={s.rankList}>
          {rows.map(({ name, count }) => {
            const href = !canTrace
              ? null
              : mode === 'domain'
                ? traceHref(name)
                : mode === 'client' && /^[\d.a-f:]+$/i.test(name) && /[.:]/.test(name)
                  ? deviceHref(name)
                  : null;
            const body = (
              <>
                <span
                  className={`${s.rankBar} ${tone === 'bad' ? s.rankBarBad : ''}`}
                  style={{ width: `${(count / max) * 100}%` }}
                  aria-hidden="true"
                />
                <span className={`${s.rankName} ${mode !== 'client' ? s.mono : ''}`}>{name}</span>
                <span className={s.rankCount}>{count.toLocaleString('zh-CN')}</span>
                {href && <ChevronRight size={13} className={s.rankArrow} aria-hidden="true" />}
              </>
            );
            return href ? (
              <Link prefetch={false} key={name} title={name} href={href} className={s.rankRow}>
                {body}
              </Link>
            ) : (
              <div key={name} title={name} className={s.rankRow}>
                {body}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/* ==================== AdGuard Home 统一设置区 ==================== */

type AdGuardTab = 'stats' | 'upstreams' | 'filters' | 'rules' | 'querylog' | 'clients';

interface DnsDraft {
  upstreamDns: string;
  upstreamMode: AdGuardUpstreamMode;
  bootstrapDns: string;
  fallbackDns: string;
  upstreamTimeout: string;
  cacheEnabled: boolean;
  cacheSize: string;
  cacheTtlMin: string;
  cacheTtlMax: string;
  cacheOptimistic: boolean;
  dnssecEnabled: boolean;
}

interface ClientDraft {
  originalName: string | null;
  name: string;
  ids: string;
  useGlobalSettings: boolean;
  filteringEnabled: boolean;
  parentalEnabled: boolean;
  safebrowsingEnabled: boolean;
  useGlobalBlockedServices: boolean;
  blockedServices: string[];
  upstreams: string;
  ignoreQuerylog: boolean;
  ignoreStatistics: boolean;
  tags: string;
}

function dnsDraftFrom(config: AdGuardUpstreamSettings): DnsDraft {
  return {
    upstreamDns: config.upstreamDns.join('\n'),
    upstreamMode: config.upstreamMode,
    bootstrapDns: config.bootstrapDns.join('\n'),
    fallbackDns: config.fallbackDns.join('\n'),
    upstreamTimeout: String(config.upstreamTimeout),
    cacheEnabled: config.cacheEnabled,
    cacheSize: String(config.cacheSize),
    cacheTtlMin: String(config.cacheTtlMin),
    cacheTtlMax: String(config.cacheTtlMax),
    cacheOptimistic: config.cacheOptimistic,
    dnssecEnabled: config.dnssecEnabled,
  };
}

function emptyClientDraft(): ClientDraft {
  return {
    originalName: null,
    name: '',
    ids: '',
    useGlobalSettings: true,
    filteringEnabled: true,
    parentalEnabled: false,
    safebrowsingEnabled: false,
    useGlobalBlockedServices: true,
    blockedServices: [],
    upstreams: '',
    ignoreQuerylog: false,
    ignoreStatistics: false,
    tags: '',
  };
}

function clientDraftFrom(client: AdGuardClientItem): ClientDraft {
  return {
    originalName: client.name,
    name: client.name,
    ids: client.ids.join('\n'),
    useGlobalSettings: client.useGlobalSettings,
    filteringEnabled: client.filteringEnabled,
    parentalEnabled: client.parentalEnabled,
    safebrowsingEnabled: client.safebrowsingEnabled,
    useGlobalBlockedServices: client.useGlobalBlockedServices,
    blockedServices: client.blockedServices,
    upstreams: client.upstreams.join('\n'),
    ignoreQuerylog: client.ignoreQuerylog,
    ignoreStatistics: client.ignoreStatistics,
    tags: client.tags.join(', '),
  };
}

function AdGuardSettingsSection({
  adguardData,
  canTrace = false,
  onRefresh,
}: {
  adguardData?: SourceResult<AdGuardDashboard>;
  canTrace?: boolean;
  onRefresh?: () => void;
}) {
  const [tab, setTab] = useState<AdGuardTab>('stats');
  const [snapshot, setSnapshot] = useState<AdGuardSettingsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [recovery, setRecovery] = useState<RecoveryAction | null>(null);
  const [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null);

  // 上游与缓存表单
  const [dnsDraft, setDnsDraft] = useState<DnsDraft | null>(null);
  const [dnsFormError, setDnsFormError] = useState('');
  const [upstreamTest, setUpstreamTest] = useState<AdGuardUpstreamTestResult | null>(null);

  // 过滤订阅表单
  const [filterGlobalEnabled, setFilterGlobalEnabled] = useState(true);
  const [filterInterval, setFilterInterval] = useState(24);
  const [newFilterName, setNewFilterName] = useState('');
  const [newFilterUrl, setNewFilterUrl] = useState('');
  const [newFilterWhitelist, setNewFilterWhitelist] = useState(false);
  const [filterFormError, setFilterFormError] = useState('');
  const [editingFilter, setEditingFilter] = useState<{
    targetUrl: string;
    whitelist: boolean;
    name: string;
    url: string;
    enabled: boolean;
  } | null>(null);

  // 自定义规则表单与检测
  const [rulesText, setRulesText] = useState('');
  const [quickRuleDomain, setQuickRuleDomain] = useState('');
  const [rulesFormError, setRulesFormError] = useState('');
  const [checkHostInput, setCheckHostInput] = useState('');
  const [checkHostResult, setCheckHostResult] = useState<AdGuardCheckHostResult | null>(null);
  const [checkHostError, setCheckHostError] = useState('');

  // 查询日志
  const [logSearch, setLogSearch] = useState('');
  const [logStatus, setLogStatus] = useState<AdGuardQueryLogStatusFilter>('all');
  const [logLimit, setLogLimit] = useState(50);
  const [logItems, setLogItems] = useState<AdGuardQueryLogItem[]>([]);
  const [logOldest, setLogOldest] = useState<string | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [logError, setLogError] = useState('');
  const logLoadedOnce = useRef(false);

  // 客户端表单
  const [clientDraft, setClientDraft] = useState<ClientDraft>(emptyClientDraft);
  const [clientFormOpen, setClientFormOpen] = useState(false);
  const [clientFormError, setClientFormError] = useState('');

  const idPrefix = useId();

  const syncFromSnapshot = useCallback((next: AdGuardSettingsSnapshot, preserveDrafts = false) => {
    setSnapshot(next);
    if (!preserveDrafts) {
      if (next.dnsConfig) setDnsDraft(dnsDraftFrom(next.dnsConfig));
      if (next.filtering) {
        setFilterGlobalEnabled(next.filtering.enabled);
        setFilterInterval(next.filtering.interval);
        setRulesText(next.filtering.userRules.join('\n'));
      }
    }
  }, []);

  const loadSettings = useCallback(async (preserveDrafts = false) => {
    setLoading(true);
    setError('');
    try {
      const data = await apiJson<AdGuardSettingsSnapshot>('/api/netdash/dns/adguard?view=settings');
      syncFromSnapshot(data, preserveDrafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法读取 AdGuard Home 设置');
    } finally {
      setLoading(false);
    }
  }, [syncFromSnapshot]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadSettings(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadSettings]);

  const loadQueryLog = useCallback(async (append = false, cursor?: string | null) => {
    setLogLoading(true);
    setLogError('');
    try {
      const params = new URLSearchParams({
        view: 'querylog',
        limit: String(logLimit),
        responseStatus: logStatus,
      });
      if (logSearch.trim()) params.set('search', logSearch.trim());
      if (append && cursor) params.set('olderThan', cursor);
      const page = await apiJson<AdGuardQueryLogPage>(`/api/netdash/dns/adguard?${params.toString()}`);
      setLogItems((prev) => (append ? [...prev, ...page.items] : page.items));
      setLogOldest(page.oldest);
      logLoadedOnce.current = true;
    } catch (err) {
      setLogError(err instanceof Error ? err.message : '读取查询日志失败');
    } finally {
      setLogLoading(false);
    }
  }, [logLimit, logSearch, logStatus]);

  useEffect(() => {
    if (tab !== 'querylog' || logLoadedOnce.current) return;
    const timer = window.setTimeout(() => {
      void loadQueryLog(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [tab, loadQueryLog]);

  const postAdGuard = useCallback(async <T,>(payload: Record<string, unknown>, label: string): Promise<T> => {
    setBusyAction(label);
    setError('');
    setNotice('');
    try {
      return await apiJson<T>('/api/netdash/dns/adguard', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } finally {
      setBusyAction('');
    }
  }, []);

  const openConfirm = useCallback((spec: Omit<ConfirmSpec, 'onConfirm'>, task: () => Promise<void>) => {
    setConfirmSpec({
      ...spec,
      onConfirm: async () => {
        try {
          await task();
          setConfirmSpec(null);
        } catch (err) {
          setConfirmSpec(null);
          setError(err instanceof Error ? err.message : '执行失败，请刷新核对当前状态');
        }
      },
    });
  }, []);

  // --- 保护开关 ---
  const triggerProtection = (enabled: boolean, durationMinutes?: number) => {
    const label = enabled
      ? '恢复 AdGuard Home 全网 DNS 拦截'
      : durationMinutes
        ? `暂停全网 DNS 拦截 ${durationMinutes} 分钟`
        : '永久暂停全网 DNS 拦截';
    openConfirm(
      {
        title: `${label}？`,
        description: enabled
          ? '开启后全网设备的 DNS 请求将重新经过 AdGuard Home 过滤订阅与自定义规则。'
          : durationMinutes
            ? `暂停 ${durationMinutes} 分钟期间所有设备将跳过广告与规则过滤，到期后自动恢复。`
            : '永久暂停期间所有设备将跳过过滤，需手动再次开启。',
        impact: '影响范围：所有指向 AdGuard Home 的局域网设备。',
        confirmLabel: enabled ? '确认开启' : '确认暂停',
        danger: !enabled,
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          status: AdGuardSettingsSnapshot['status'];
          dnsConfig: AdGuardUpstreamSettings | null;
        }>({
          action: 'set-protection',
          enabled,
          ...(enabled || durationMinutes === undefined ? {} : { durationMs: durationMinutes * 60_000 }),
        }, 'protection');
        setSnapshot((prev) => (prev ? {
          ...prev,
          status: res.status ?? prev.status,
          dnsConfig: res.dnsConfig ?? prev.dnsConfig,
          sampledAt: Date.now(),
        } : prev));
        setNotice(res.message);
        onRefresh?.();
        setRecovery(
          !enabled
            ? { label: '立即恢复拦截', onTrigger: () => triggerProtection(true) }
            : null,
        );
      },
    );
  };

  // --- 上游测试与保存 ---
  const parseDnsDraftPayload = () => {
    if (!dnsDraft) return null;
    const upstreamDns = splitLines(dnsDraft.upstreamDns);
    const bootstrapDns = splitLines(dnsDraft.bootstrapDns);
    const fallbackDns = splitLines(dnsDraft.fallbackDns);
    if (!upstreamDns.length || !upstreamDns.some((line) => !line.startsWith('#'))) {
      setDnsFormError('请至少填写 1 条有效的非注释上游 DNS 服务器');
      return null;
    }
    if (!isIntegerInRange(dnsDraft.upstreamTimeout, 1, 60)) {
      setDnsFormError('上游超时需为 1–60 之间的整数秒');
      return null;
    }
    if (!isIntegerInRange(dnsDraft.cacheSize, 0, 268_435_456)) {
      setDnsFormError('缓存容量需为 0–268435456 之间的整数（字节）');
      return null;
    }
    if (!isIntegerInRange(dnsDraft.cacheTtlMin, 0, 86_400)) {
      setDnsFormError('最小 TTL 需为 0–86400 之间的整数秒');
      return null;
    }
    if (!isIntegerInRange(dnsDraft.cacheTtlMax, 0, 604_800)) {
      setDnsFormError('最大 TTL 需为 0–604800 之间的整数秒');
      return null;
    }
    const cacheTtlMin = Number(dnsDraft.cacheTtlMin);
    const cacheTtlMax = Number(dnsDraft.cacheTtlMax);
    if (cacheTtlMax !== 0 && cacheTtlMin > cacheTtlMax) {
      setDnsFormError('最小缓存 TTL 不能大于最大缓存 TTL（最大 TTL 设为 0 表示不限制）');
      return null;
    }
    setDnsFormError('');
    return {
      upstreamDns,
      upstreamMode: dnsDraft.upstreamMode,
      bootstrapDns,
      fallbackDns,
      upstreamTimeout: Number(dnsDraft.upstreamTimeout),
      cacheEnabled: dnsDraft.cacheEnabled,
      cacheSize: Number(dnsDraft.cacheSize),
      cacheTtlMin,
      cacheTtlMax,
      cacheOptimistic: dnsDraft.cacheOptimistic,
      dnssecEnabled: dnsDraft.dnssecEnabled,
    };
  };

  const handleTestUpstreams = async () => {
    const payload = parseDnsDraftPayload();
    if (!payload) return;
    setUpstreamTest(null);
    try {
      const result = await postAdGuard<AdGuardUpstreamTestResult>({
        action: 'test-upstreams',
        upstreamDns: payload.upstreamDns,
        bootstrapDns: payload.bootstrapDns,
        fallbackDns: payload.fallbackDns,
      }, 'test-upstreams');
      setUpstreamTest(result);
      setNotice(result.ok ? '全部上游 DNS 连通性测试通过' : '部分上游 DNS 测试未通过，请检查下方明细');
    } catch (err) {
      setDnsFormError(err instanceof Error ? err.message : '测试上游连通性失败');
    }
  };

  const restorePreviousDns = useCallback((previous: AdGuardUpstreamSettings) => {
    openConfirm(
      {
        title: '恢复修改前的 AdGuard Home DNS 配置？',
        description: '将写回本次变更前快照的上游 DNS、查询模式、超时、缓存与 DNSSEC 配置，并重新回读核验。',
        diff: [
          { label: '上游条数', value: `${previous.upstreamDns.length} 条` },
          { label: '查询模式', value: UPSTREAM_MODE_LABELS[previous.upstreamMode] },
          { label: '超时 / 缓存', value: `${previous.upstreamTimeout} 秒 · ${previous.cacheEnabled ? formatBytesMb(previous.cacheSize) : '关闭'}` },
        ],
        confirmLabel: '确认恢复',
      },
      async () => {
        const res = await postAdGuard<{ message: string; dnsConfig: AdGuardUpstreamSettings }>({
          action: 'update-dns-config',
          config: {
            upstreamDns: previous.upstreamDns,
            upstreamMode: previous.upstreamMode,
            bootstrapDns: previous.bootstrapDns,
            fallbackDns: previous.fallbackDns,
            upstreamTimeout: previous.upstreamTimeout,
            cacheEnabled: previous.cacheEnabled,
            cacheSize: previous.cacheSize,
            cacheTtlMin: previous.cacheTtlMin,
            cacheTtlMax: previous.cacheTtlMax,
            cacheOptimistic: previous.cacheOptimistic,
            dnssecEnabled: previous.dnssecEnabled,
          },
        }, 'restore-dns');
        setSnapshot((prev) => (prev ? { ...prev, dnsConfig: res.dnsConfig, sampledAt: Date.now() } : prev));
        setDnsDraft(dnsDraftFrom(res.dnsConfig));
        setNotice('已恢复修改前的 AdGuard Home 上游与缓存配置');
        setRecovery(null);
      },
    );
  }, [openConfirm, postAdGuard]);

  const handleSaveDnsConfig = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const payload = parseDnsDraftPayload();
    if (!payload) return;
    openConfirm(
      {
        title: '保存 AdGuard Home 上游与缓存配置？',
        description: '写入后服务端将立即回读核验；如回读校验异常会自动尝试回滚到修改前配置。',
        impact: '请确认上游地址可达（建议先点击「测试上游连通性」），错误的上游可能导致全网无法解析域名。',
        diff: [
          { label: '上游 DNS', value: `${payload.upstreamDns.filter((l) => !l.startsWith('#')).length} 条有效规则` },
          { label: '查询模式', value: UPSTREAM_MODE_LABELS[payload.upstreamMode] },
          { label: '缓存与 DNSSEC', value: `${payload.cacheEnabled ? formatBytesMb(payload.cacheSize) : '关闭'} · DNSSEC ${payload.dnssecEnabled ? '开启' : '关闭'}` },
        ],
        confirmLabel: '确认保存配置',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          dnsConfig: AdGuardUpstreamSettings;
          previous: AdGuardUpstreamSettings | null;
        }>({
          action: 'update-dns-config',
          config: payload,
        }, 'save-dns');
        setSnapshot((prev) => (prev ? { ...prev, dnsConfig: res.dnsConfig, sampledAt: Date.now() } : prev));
        setDnsDraft(dnsDraftFrom(res.dnsConfig));
        setNotice(res.message);
        setRecovery(
          res.previous
            ? { label: '恢复修改前配置', onTrigger: () => restorePreviousDns(res.previous!) }
            : null,
        );
      },
    );
  };

  // --- 过滤订阅 ---
  const handleSaveFilteringGlobal = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    openConfirm(
      {
        title: '保存过滤订阅全局设置？',
        description: `全局过滤将设为「${filterGlobalEnabled ? '启用' : '停用'}」，自动更新周期为「${FILTER_INTERVAL_OPTIONS.find((o) => o.value === filterInterval)?.label ?? `${filterInterval} 小时`}」。`,
        confirmLabel: '确认保存',
        danger: !filterGlobalEnabled,
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
        }>({
          action: 'update-filtering-config',
          enabled: filterGlobalEnabled,
          interval: filterInterval,
        }, 'filter-config');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
          setFilterGlobalEnabled(res.filtering.enabled);
          setFilterInterval(res.filtering.interval);
        }
        setNotice(res.message);
        setRecovery(null);
      },
    );
  };

  const handleAddFilter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = newFilterName.trim();
    const url = newFilterUrl.trim();
    if (!name) {
      setFilterFormError('请输入订阅名称');
      return;
    }
    if (!isValidHttpUrl(url)) {
      setFilterFormError('请输入合法的 http:// 或 https:// 订阅地址');
      return;
    }
    setFilterFormError('');
    openConfirm(
      {
        title: `添加${newFilterWhitelist ? '白名单' : '拦截'}订阅？`,
        description: 'AdGuard Home 将立即下载并解析该远程规则列表。',
        diff: [
          { label: '订阅名称', value: name },
          { label: '订阅地址', value: url },
        ],
        confirmLabel: '确认添加',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
        }>({
          action: 'add-filter',
          name,
          url,
          whitelist: newFilterWhitelist,
        }, 'add-filter');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
        }
        setNewFilterName('');
        setNewFilterUrl('');
        setNotice(res.message);
        setRecovery(null);
      },
    );
  };

  const toggleFilterEnabled = (item: AdGuardFilterItem) => {
    const nextEnabled = !item.enabled;
    openConfirm(
      {
        title: `${nextEnabled ? '启用' : '停用'}订阅「${item.name}」？`,
        description: `订阅地址：${item.url}`,
        confirmLabel: nextEnabled ? '确认启用' : '确认停用',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
        }>({
          action: 'update-filter',
          targetUrl: item.url,
          whitelist: item.whitelist,
          name: item.name,
          url: item.url,
          enabled: nextEnabled,
        }, 'toggle-filter');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
        }
        setNotice(res.message);
        setRecovery(null);
      },
    );
  };

  const handleSaveEditedFilter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingFilter) return;
    const name = editingFilter.name.trim();
    const url = editingFilter.url.trim();
    if (!name || !isValidHttpUrl(url)) {
      setFilterFormError('订阅名称不能为空且地址必须为合法的 http(s):// 链接');
      return;
    }
    setFilterFormError('');
    const target = editingFilter;
    openConfirm(
      {
        title: `保存订阅「${name}」修改？`,
        description: '更新后将重新加载该订阅列表。',
        diff: [
          { label: '名称', value: name },
          { label: '地址', value: url },
        ],
        confirmLabel: '确认保存',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
        }>({
          action: 'update-filter',
          targetUrl: target.targetUrl,
          whitelist: target.whitelist,
          name,
          url,
          enabled: target.enabled,
        }, 'edit-filter');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
        }
        setEditingFilter(null);
        setNotice(res.message);
        setRecovery(null);
      },
    );
  };

  const triggerRemoveFilter = (item: AdGuardFilterItem) => {
    openConfirm(
      {
        title: `删除${item.whitelist ? '白名单' : '拦截'}订阅「${item.name}」？`,
        description: `删除后该订阅的 ${item.rulesCount.toLocaleString('zh-CN')} 条规则将立即失效。`,
        diff: [{ label: '订阅地址', value: item.url }],
        confirmLabel: '确认删除',
        danger: true,
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
          removed: AdGuardFilterItem | null;
        }>({
          action: 'remove-filter',
          url: item.url,
          whitelist: item.whitelist,
        }, 'remove-filter');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
        }
        setNotice(res.message);
        const removed = res.removed ?? item;
        setRecovery({
          label: '撤销删除（重新添加）',
          onTrigger: () => openConfirm(
            {
              title: `重新添加订阅「${removed.name}」？`,
              description: `将恢复 ${removed.whitelist ? '白名单' : '拦截'}订阅 ${removed.url}。`,
              confirmLabel: '确认恢复',
            },
            async () => {
              const restored = await postAdGuard<{
                message: string;
                filtering: AdGuardSettingsSnapshot['filtering'];
              }>({
                action: 'add-filter',
                name: removed.name,
                url: removed.url,
                whitelist: removed.whitelist,
              }, 'restore-filter');
              if (restored.filtering) {
                setSnapshot((prev) => (prev ? { ...prev, filtering: restored.filtering, sampledAt: Date.now() } : prev));
              }
              setNotice(`已恢复订阅「${removed.name}」`);
              setRecovery(null);
            },
          ),
        });
      },
    );
  };

  const triggerRefreshFilters = (whitelist: boolean) => {
    openConfirm(
      {
        title: `立即刷新全部${whitelist ? '白名单' : '拦截'}订阅？`,
        description: 'AdGuard Home 将向各远程订阅源请求最新规则，耗时视上游网络情况而定（最多约 20 秒）。',
        confirmLabel: '立即刷新',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
        }>({
          action: 'refresh-filters',
          whitelist,
        }, 'refresh-filters');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
        }
        setNotice(res.message);
        setRecovery(null);
      },
    );
  };

  // --- 自定义规则 ---
  const parsedRules = useMemo(() => {
    const rawLines = rulesText.split(/\r?\n/);
    const trimmed = rawLines.filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''));
    const activeCount = trimmed.filter((line) => {
      const t = line.trim();
      return t.length > 0 && !t.startsWith('!') && !t.startsWith('#');
    }).length;
    return { lines: trimmed, activeCount };
  }, [rulesText]);

  const appendQuickDraftRule = (mode: 'block' | 'allow') => {
    const host = normalizeDomainInput(quickRuleDomain);
    if (!host) {
      setRulesFormError('请输入有效域名或网址后再生成规则');
      return;
    }
    const rule = mode === 'block' ? `||${host}^` : `@@||${host}^`;
    const existing = rulesText.split(/\r?\n/).map((line) => line.trim());
    if (existing.includes(rule)) {
      setRulesFormError(`草稿中已包含规则 ${rule}`);
      return;
    }
    setRulesFormError('');
    setRulesText((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n${rule}` : rule));
    setQuickRuleDomain('');
  };

  const restoreUserRules = useCallback((previousRules: string[]) => {
    openConfirm(
      {
        title: '恢复修改前的自定义规则？',
        description: `将写回本次修改前的 ${previousRules.length} 行自定义规则。`,
        confirmLabel: '确认恢复',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
        }>({
          action: 'set-user-rules',
          rules: previousRules,
        }, 'restore-rules');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
          setRulesText(res.filtering.userRules.join('\n'));
        }
        setNotice('已恢复修改前的自定义规则');
        setRecovery(null);
      },
    );
  }, [openConfirm, postAdGuard]);

  const handleSaveRules = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (parsedRules.lines.length > 5000) {
      setRulesFormError('自定义规则最多支持 5000 行');
      return;
    }
    if (parsedRules.lines.some((line) => line.length > 512)) {
      setRulesFormError('单行规则长度不能超过 512 个字符');
      return;
    }
    setRulesFormError('');
    const currentLines = snapshot?.filtering?.userRules ?? [];
    openConfirm(
      {
        title: '保存 AdGuard Home 自定义规则？',
        description: '保存后将立即覆盖全网生效的自定义过滤规则；如回读核验失败服务端会自动尝试恢复原规则。',
        diff: [
          { label: '原规则行数', value: `${currentLines.length} 行` },
          { label: '新规则行数', value: `${parsedRules.lines.length} 行（其中有效规则 ${parsedRules.activeCount} 条）` },
        ],
        confirmLabel: '确认保存规则',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
          previousRules: string[] | null;
        }>({
          action: 'set-user-rules',
          rules: parsedRules.lines,
        }, 'save-rules');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
          setRulesText(res.filtering.userRules.join('\n'));
        }
        setNotice(res.message);
        setRecovery(
          res.previousRules
            ? { label: '恢复修改前规则', onTrigger: () => restoreUserRules(res.previousRules!) }
            : null,
        );
      },
    );
  };

  const handleCheckHost = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const host = normalizeDomainInput(checkHostInput);
    if (!host) {
      setCheckHostError('请输入有效域名或网址');
      return;
    }
    setCheckHostError('');
    setCheckHostResult(null);
    setBusyAction('check-host');
    try {
      const checked = await apiJson<AdGuardCheckHostResult>(
        `/api/netdash/dns/adguard?view=check-host&name=${encodeURIComponent(host)}`,
      );
      setCheckHostResult(checked);
    } catch (err) {
      setCheckHostError(err instanceof Error ? err.message : '规则测试失败');
    } finally {
      setBusyAction('');
    }
  };

  const quickAppendRuleFromLog = (domain: string, mode: 'block' | 'allow') => {
    const rule = mode === 'block' ? `||${domain}^` : `@@||${domain}^`;
    openConfirm(
      {
        title: mode === 'block' ? `拦截域名 ${domain}？` : `放行域名 ${domain}？`,
        description: `将在 AdGuard Home 自定义规则末尾追加 ${rule}（自动去重）。`,
        impact: '影响范围：全网设备对该域名及其子域名的 DNS 解析。',
        confirmLabel: mode === 'block' ? '确认拦截' : '确认放行',
        danger: mode === 'block',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          filtering: AdGuardSettingsSnapshot['filtering'];
          previousRules: string[];
        }>({
          action: 'append-user-rule',
          rule,
        }, 'append-rule');
        if (res.filtering) {
          setSnapshot((prev) => (prev ? { ...prev, filtering: res.filtering, sampledAt: Date.now() } : prev));
          setRulesText(res.filtering.userRules.join('\n'));
        }
        setNotice(res.message);
        setRecovery({
          label: '撤销此规则',
          onTrigger: () => restoreUserRules(res.previousRules),
        });
      },
    );
  };

  // --- 客户端 ---
  const handleSaveClient = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = clientDraft.name.trim();
    const ids = splitTokens(clientDraft.ids);
    const upstreams = splitLines(clientDraft.upstreams);
    const tags = splitTokens(clientDraft.tags);
    if (!name) {
      setClientFormError('请输入客户端名称');
      return;
    }
    if (!ids.length) {
      setClientFormError('请至少填写一个 IP、CIDR、MAC 或 ClientID');
      return;
    }
    setClientFormError('');
    const clientPayload = {
      name,
      ids,
      useGlobalSettings: clientDraft.useGlobalSettings,
      filteringEnabled: clientDraft.filteringEnabled,
      parentalEnabled: clientDraft.parentalEnabled,
      safebrowsingEnabled: clientDraft.safebrowsingEnabled,
      useGlobalBlockedServices: clientDraft.useGlobalBlockedServices,
      blockedServices: clientDraft.blockedServices,
      upstreams,
      ignoreQuerylog: clientDraft.ignoreQuerylog,
      ignoreStatistics: clientDraft.ignoreStatistics,
      tags,
    };
    const isEdit = Boolean(clientDraft.originalName);
    const originalName = clientDraft.originalName;
    openConfirm(
      {
        title: isEdit ? `更新客户端「${name}」？` : `新增客户端「${name}」？`,
        description: '保存后匹配到对应标识符的设备将按该客户端规则解析与过滤 DNS。',
        diff: [
          { label: '标识符', value: ids.join(' · ') },
          { label: '策略模式', value: clientPayload.useGlobalSettings ? '跟随全局设置' : '使用独立过滤开关' },
          { label: '独立上游', value: upstreams.length ? `${upstreams.length} 条` : '沿用全局上游' },
        ],
        confirmLabel: isEdit ? '确认更新' : '确认新增',
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          clients: AdGuardSettingsSnapshot['clients'];
          previous?: AdGuardClientItem | null;
        }>(
          isEdit
            ? { action: 'update-client', originalName, client: clientPayload }
            : { action: 'add-client', client: clientPayload },
          'save-client',
        );
        if (res.clients) {
          setSnapshot((prev) => (prev ? { ...prev, clients: res.clients, sampledAt: Date.now() } : prev));
        }
        setClientFormOpen(false);
        setClientDraft(emptyClientDraft());
        setNotice(res.message);
        if (isEdit && res.previous) {
          const previousClient = res.previous;
          setRecovery({
            label: '恢复修改前客户端',
            onTrigger: () => openConfirm(
              {
                title: `恢复客户端「${previousClient.name}」的旧配置？`,
                description: '将写回修改前的标识符、独立开关与上游配置。',
                confirmLabel: '确认恢复',
              },
              async () => {
                const restored = await postAdGuard<{
                  message: string;
                  clients: AdGuardSettingsSnapshot['clients'];
                }>({
                  action: 'update-client',
                  originalName: name,
                  client: previousClient,
                }, 'restore-client');
                if (restored.clients) {
                  setSnapshot((prev) => (prev ? { ...prev, clients: restored.clients, sampledAt: Date.now() } : prev));
                }
                setNotice(`已恢复客户端「${previousClient.name}」配置`);
                setRecovery(null);
              },
            ),
          });
        } else {
          setRecovery(null);
        }
      },
    );
  };

  const triggerDeleteClient = (client: AdGuardClientItem) => {
    openConfirm(
      {
        title: `删除客户端「${client.name}」？`,
        description: '删除后该设备将恢复跟随 AdGuard Home 全局过滤与上游策略。',
        diff: [{ label: '标识符', value: client.ids.join(' · ') }],
        confirmLabel: '确认删除',
        danger: true,
      },
      async () => {
        const res = await postAdGuard<{
          message: string;
          clients: AdGuardSettingsSnapshot['clients'];
          removed: AdGuardClientItem | null;
        }>({
          action: 'delete-client',
          name: client.name,
        }, 'delete-client');
        if (res.clients) {
          setSnapshot((prev) => (prev ? { ...prev, clients: res.clients, sampledAt: Date.now() } : prev));
        }
        setNotice(res.message);
        const removed = res.removed ?? client;
        setRecovery({
          label: '撤销删除（重建客户端）',
          onTrigger: () => openConfirm(
            {
              title: `重新创建客户端「${removed.name}」？`,
              description: `将恢复标识符 ${removed.ids.join(' · ')} 的独立配置。`,
              confirmLabel: '确认恢复',
            },
            async () => {
              const restored = await postAdGuard<{
                message: string;
                clients: AdGuardSettingsSnapshot['clients'];
              }>({
                action: 'add-client',
                client: removed,
              }, 'restore-client');
              if (restored.clients) {
                setSnapshot((prev) => (prev ? { ...prev, clients: restored.clients, sampledAt: Date.now() } : prev));
              }
              setNotice(`已恢复客户端「${removed.name}」`);
              setRecovery(null);
            },
          ),
        });
      },
    );
  };

  // 合并实时监控数据与可编辑配置快照
  const dash = adguardData?.data ?? null;
  const effectiveStatus = snapshot?.status ?? dash?.status ?? null;
  const dnsConfig = snapshot?.dnsConfig ?? null;
  const filtering = snapshot?.filtering ?? null;
  const clients = snapshot?.clients ?? null;
  const stats = dash?.stats ?? null;
  const queryQuality = dash?.queryQuality ?? null;
  const protectionDisabledUntil = dnsConfig?.protectionDisabledUntil ?? dash?.dnsConfig?.protectionDisabledUntil ?? null;
  const dashFiltering = dash?.filtering ?? null;
  const filteringSummary = filtering
    ? (() => {
        const enabledFilters = filtering.filters.filter((f) => f.enabled);
        return {
          activeFilters: enabledFilters.length,
          rulesCount: enabledFilters.reduce((sum, f) => sum + f.rulesCount, 0),
          userRulesCount: filtering.userRules.length,
        };
      })()
    : dashFiltering
      ? {
          activeFilters: dashFiltering.activeFilters,
          rulesCount: dashFiltering.rulesCount,
          userRulesCount: dashFiltering.userRulesCount,
        }
      : null;

  const isBusy = Boolean(busyAction);

  const tabs: Array<{ id: AdGuardTab; label: string; count?: number }> = [
    { id: 'stats', label: '统计排行' },
    { id: 'upstreams', label: '上游与缓存', count: dnsConfig?.upstreamDns.filter((l) => !l.startsWith('#')).length },
    {
      id: 'filters',
      label: '过滤订阅',
      count: filtering ? filtering.filters.length + filtering.whitelistFilters.length : undefined,
    },
    { id: 'rules', label: '自定义规则', count: filtering?.userRules.length },
    { id: 'querylog', label: '查询日志' },
    { id: 'clients', label: '客户端', count: clients?.clients.length },
  ];

  const kpiItems = [
    { label: 'DNS 查询', value: stats ? stats.numDnsQueries.toLocaleString('zh-CN') : '—', tone: s.kpiBlue },
    { label: '已拦截', value: stats ? stats.numBlockedFiltering.toLocaleString('zh-CN') : '—', tone: s.kpiBad },
    { label: '拦截率', value: stats ? `${stats.blockRate.toFixed(2)}%` : '—', tone: '' },
    { label: '平均处理耗时', value: stats ? `${stats.avgProcessingMs.toFixed(1)} ms` : '—', tone: '' },
  ];

  const statusBadge = !effectiveStatus
    ? { label: loading ? '读取中' : '状态暂不可用', cls: s.badgeNeutral, icon: ShieldAlert }
    : !effectiveStatus.running
      ? { label: '服务未运行', cls: s.badgeBad, icon: ShieldAlert }
      : effectiveStatus.protectionEnabled
        ? { label: 'DNS 拦截已开启', cls: s.badgeOk, icon: ShieldCheck }
        : { label: 'DNS 拦截已暂停', cls: s.badgeWarn, icon: ShieldAlert };

  const StatusIcon = statusBadge.icon;

  return (
    <section className={s.root} aria-label="AdGuard Home">
      <ConfirmDialog spec={confirmSpec} busy={isBusy} onClose={() => setConfirmSpec(null)} />

      {/* 顶部单条紧凑保护状态与操作栏 */}
      <div className={`u5-panel ${s.statusStrip}`}>
        <div className={s.statusStripMain}>
          <span className={`u5-badge ${statusBadge.cls}`}>
            <StatusIcon size={12} aria-hidden="true" />
            {statusBadge.label}
          </span>
          <span className={`${s.statusMeta} u5-mono`}>
            {[
              effectiveStatus?.version ? `v${effectiveStatus.version.replace(/^v/i, '')}` : null,
              effectiveStatus?.dnsPort ? `端口 ${effectiveStatus.dnsPort}` : null,
              filteringSummary
                ? `${filteringSummary.activeFilters} 个订阅 · ${filteringSummary.rulesCount.toLocaleString('zh-CN')} 条规则 · ${filteringSummary.userRulesCount} 条自定义`
                : null,
              protectionDisabledUntil ? `恢复于 ${formatDateTime(protectionDisabledUntil)}` : null,
            ].filter(Boolean).join(' · ') || 'AdGuard Home 实时控制与统计'}
          </span>
        </div>

        <div className={s.buttonRow}>
          {effectiveStatus?.running && (
            effectiveStatus.protectionEnabled ? (
              <>
                {[5, 15, 60].map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    className="u5-btn u5-btn-secondary"
                    disabled={isBusy}
                    onClick={() => triggerProtection(false, minutes)}
                  >
                    暂停 {minutes} 分钟
                  </button>
                ))}
                <button
                  type="button"
                  className="u5-btn u5-btn-danger"
                  disabled={isBusy}
                  onClick={() => triggerProtection(false)}
                >
                  永久暂停
                </button>
              </>
            ) : (
              <button
                type="button"
                className="u5-btn u5-btn-primary"
                disabled={isBusy}
                onClick={() => triggerProtection(true)}
              >
                恢复拦截
              </button>
            )
          )}
          <Link className="u5-btn u5-btn-secondary" href={TRACE_BASE} prefetch={false}>
            链路分析 <ExternalLink size={12} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className="u5-btn u5-btn-secondary"
            disabled={loading || isBusy}
            onClick={() => {
              void loadSettings(false);
              onRefresh?.();
            }}
          >
            <RefreshCw size={13} aria-hidden="true" /> {loading ? '读取中…' : '刷新'}
          </button>
        </div>
      </div>

      {adguardData?.error && (
        <div className="u5-alert u5-alert-bad" role="alert">
          <span>{adguardData.error}</span>
        </div>
      )}

      {error && (
        <div className="u5-alert u5-alert-bad" role="alert">
          <span>{error}</span>
          <button type="button" className="u5-btn u5-btn-secondary" disabled={loading} onClick={() => void loadSettings(true)}>
            刷新核对状态
          </button>
        </div>
      )}

      {snapshot?.warnings.map((warning) => (
        <div key={warning} className="u5-alert u5-alert-warn" role="status">
          <span>部分子配置读取受限：{warning}</span>
        </div>
      ))}

      {notice && (
        <div className="u5-alert u5-alert-ok" role="status">
          <span>{notice}</span>
          {recovery && (
            <button type="button" className="u5-btn u5-btn-secondary" disabled={isBusy} onClick={recovery.onTrigger}>
              <Undo2 size={13} aria-hidden="true" /> {recovery.label}
            </button>
          )}
        </div>
      )}

      {/* 4 格紧凑核心指标条 */}
      <div className={s.kpiStrip} aria-label="AdGuard Home 核心统计">
        {kpiItems.map((item) => (
          <div key={item.label} className={`u5-panel ${s.kpiCell}`}>
            <span className={s.kpiLabel}>{item.label}</span>
            <strong className={`${s.kpiValue} ${item.tone}`}>{item.value}</strong>
          </div>
        ))}
      </div>

      {/* 6 页签分段切换 */}
      <div className={s.segBar}>
        <div className={s.segScroll}>
          <div className="u5-capsule-seg" role="tablist" aria-label="AdGuard Home 功能分区">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`${idPrefix}-tab-${item.id}`}
                className={tab === item.id ? 'on' : ''}
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
              >
                {item.label}
                {item.count !== undefined && <span className={s.segCount}>{item.count}</span>}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 1. 统计排行 */}
      <div
        role="tabpanel"
        aria-labelledby={`${idPrefix}-tab-stats`}
        hidden={tab !== 'stats'}
        className={s.panel}
      >
        {!stats && !queryQuality ? (
          <div className={`u5-panel ${s.sectionPanel}`}>
            <p className={s.empty}>当前暂无 AdGuard Home 统计数据</p>
          </div>
        ) : (
          <>
            {stats && <DnsHistoryChart history={stats.history} />}
            {queryQuality && (
              <div className={`u5-panel ${s.qualityStrip}`}>
                <span className={`${s.qualityLead} u5-mono`}>近期查询样本 {queryQuality.total} 条</span>
                <div className={`${s.qualityItems} u5-mono`}>
                  <span>缓存命中 {queryQuality.cacheHitRate.toFixed(1)}%</span>
                  <span>解析失败 {queryQuality.failures}</span>
                  <span>NXDOMAIN {queryQuality.nxdomain}</span>
                  <span>平均延迟 {queryQuality.averageLatency.toFixed(1)} ms</span>
                </div>
              </div>
            )}
            {stats && (
              <div className={s.rankingsGrid}>
                <AdGuardRankingCard title="高频查询域名" mode="domain" canTrace={canTrace} rows={stats.topQueriedDomains} />
                <AdGuardRankingCard title="拦截域名" mode="domain" canTrace={canTrace} tone="bad" rows={stats.topBlockedDomains} />
                <AdGuardRankingCard title="活跃客户端" mode="client" canTrace={canTrace} rows={stats.topClients} />
                <AdGuardRankingCard
                  title="上游 DNS"
                  mode="server"
                  canTrace={false}
                  rows={stats.topUpstreams.map((row) => ({
                    name: `${row.addr} · ${row.avgMs.toFixed(1)} ms`,
                    count: row.count,
                  }))}
                />
              </div>
            )}
          </>
        )}
      </div>

      {/* 其余 5 个配置页签等待 settings 快照 */}
      {tab !== 'stats' && loading && !snapshot ? (
        <ConsoleLoading label="正在读取 AdGuard Home 配置" variant="settings" />
      ) : (
        <>
          {/* 2. 上游与缓存 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-tab-upstreams`}
            hidden={tab !== 'upstreams'}
            className={s.panel}
          >
            {!dnsDraft ? (
              <div className={`u5-panel ${s.sectionPanel}`}>
                <p className={s.empty}>当前未能读取 DNS 上游配置，请点击右上角「刷新」重试。</p>
              </div>
            ) : (
              <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleSaveDnsConfig} aria-label="上游 DNS 与缓存配置">
                <div className={s.sectionHead}>
                  <div className={s.sectionHeadText}>
                    <h3 className="u5-sec-title">上游 DNS 与解析缓存</h3>
                    <span className={s.sectionSub}>支持 IP/端口、DoH、DoT、DoQ 及 [/domain/] 分流语法，保存后自动回读校验</span>
                  </div>
                </div>

                <fieldset className={s.fieldset}>
                  <legend>上游服务器</legend>
                  <div className={s.grid2}>
                    <div className={`${s.field} ${s.wide}`}>
                      <label htmlFor={`${idPrefix}-upstream`}>上游 DNS 服务器（每行一条，支持 # 注释）</label>
                      <textarea
                        id={`${idPrefix}-upstream`}
                        name="upstreamDns"
                        rows={5}
                        className={`u5-textarea ${s.mono}`}
                        autoCapitalize="none"
                        spellCheck={false}
                        disabled={isBusy}
                        value={dnsDraft.upstreamDns}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, upstreamDns: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-mode`}>上游查询模式</label>
                      <select
                        id={`${idPrefix}-mode`}
                        name="upstreamMode"
                        className="u5-select"
                        disabled={isBusy}
                        value={dnsDraft.upstreamMode}
                        onChange={(event) => setDnsDraft({ ...dnsDraft, upstreamMode: event.target.value as AdGuardUpstreamMode })}
                      >
                        {Object.entries(UPSTREAM_MODE_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-timeout`}>上游超时（秒，1–60）</label>
                      <input
                        id={`${idPrefix}-timeout`}
                        name="upstreamTimeout"
                        className={`u5-input ${s.mono}`}
                        inputMode="numeric"
                        disabled={isBusy}
                        value={dnsDraft.upstreamTimeout}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, upstreamTimeout: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-bootstrap`}>Bootstrap DNS（纯 IP 或 IP:端口，每行一条）</label>
                      <textarea
                        id={`${idPrefix}-bootstrap`}
                        name="bootstrapDns"
                        rows={3}
                        className={`u5-textarea ${s.mono}`}
                        autoCapitalize="none"
                        spellCheck={false}
                        disabled={isBusy}
                        value={dnsDraft.bootstrapDns}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, bootstrapDns: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-fallback`}>后备 DNS 服务器（可选，每行一条）</label>
                      <textarea
                        id={`${idPrefix}-fallback`}
                        name="fallbackDns"
                        rows={3}
                        className={`u5-textarea ${s.mono}`}
                        autoCapitalize="none"
                        spellCheck={false}
                        disabled={isBusy}
                        value={dnsDraft.fallbackDns}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, fallbackDns: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                  </div>
                </fieldset>

                <fieldset className={s.fieldset}>
                  <legend>缓存与安全选项</legend>
                  <div className={s.checkboxRow}>
                    <label className={s.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={dnsDraft.cacheEnabled}
                        disabled={isBusy}
                        onChange={(event) => setDnsDraft({ ...dnsDraft, cacheEnabled: event.target.checked })}
                      />
                      启用 DNS 缓存
                    </label>
                    <label className={s.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={dnsDraft.cacheOptimistic}
                        disabled={isBusy}
                        onChange={(event) => setDnsDraft({ ...dnsDraft, cacheOptimistic: event.target.checked })}
                      />
                      乐观缓存（过期先应答再后台续期）
                    </label>
                    <label className={s.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={dnsDraft.dnssecEnabled}
                        disabled={isBusy}
                        onChange={(event) => setDnsDraft({ ...dnsDraft, dnssecEnabled: event.target.checked })}
                      />
                      启用 DNSSEC 校验
                    </label>
                  </div>

                  <div className={s.grid3}>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-cache-size`}>
                        缓存容量（字节，当前约 {formatBytesMb(Number(dnsDraft.cacheSize) || 0)}）
                      </label>
                      <input
                        id={`${idPrefix}-cache-size`}
                        name="cacheSize"
                        className={`u5-input ${s.mono}`}
                        inputMode="numeric"
                        disabled={isBusy}
                        value={dnsDraft.cacheSize}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, cacheSize: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-ttl-min`}>最小缓存 TTL（秒，0 表示不覆盖）</label>
                      <input
                        id={`${idPrefix}-ttl-min`}
                        name="cacheTtlMin"
                        className={`u5-input ${s.mono}`}
                        inputMode="numeric"
                        disabled={isBusy}
                        value={dnsDraft.cacheTtlMin}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, cacheTtlMin: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-ttl-max`}>最大缓存 TTL（秒，0 表示不覆盖）</label>
                      <input
                        id={`${idPrefix}-ttl-max`}
                        name="cacheTtlMax"
                        className={`u5-input ${s.mono}`}
                        inputMode="numeric"
                        disabled={isBusy}
                        value={dnsDraft.cacheTtlMax}
                        onChange={(event) => {
                          setDnsDraft({ ...dnsDraft, cacheTtlMax: event.target.value });
                          setDnsFormError('');
                        }}
                      />
                    </div>
                  </div>
                </fieldset>

                {dnsFormError && <div className="u5-alert u5-alert-bad" role="alert"><span>{dnsFormError}</span></div>}

                {upstreamTest && (
                  <div className={`u5-tile-soft ${s.nestedPanel}`}>
                    <div className={s.sectionHead}>
                      <h4 className="u5-sec-title">上游连通性测试结果</h4>
                      <span className={`u5-badge ${upstreamTest.ok ? s.badgeOk : s.badgeWarn}`}>
                        {upstreamTest.ok ? '全部通过' : '存在异常上游'}
                      </span>
                    </div>
                    <ul className={s.testList}>
                      {upstreamTest.results.map((item) => (
                        <li key={item.server} className={`u5-panel ${s.testItem}`}>
                          <code className={s.mono}>{item.server}</code>
                          <span className={`u5-badge ${item.ok ? s.badgeOk : s.badgeBad}`}>
                            {item.ok ? <CheckCircle2 size={11} aria-hidden="true" /> : <AlertTriangle size={11} aria-hidden="true" />}
                            {item.message}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className={s.buttonRow}>
                  <button
                    type="button"
                    className="u5-btn u5-btn-secondary"
                    disabled={isBusy}
                    onClick={() => void handleTestUpstreams()}
                  >
                    <Server size={13} aria-hidden="true" /> {busyAction === 'test-upstreams' ? '测试中…' : '测试上游连通性'}
                  </button>
                  <button
                    type="button"
                    className="u5-btn u5-btn-secondary"
                    disabled={isBusy}
                    onClick={() => openConfirm(
                      {
                        title: '清空 AdGuard Home DNS 缓存？',
                        description: '清空后后续请求将重新向上游解析，不会修改上游配置。',
                        confirmLabel: '确认清空',
                      },
                      async () => {
                        const res = await postAdGuard<{ message: string }>({ action: 'clear-cache' }, 'clear-cache');
                        setNotice(res.message);
                        setRecovery(null);
                      },
                    )}
                  >
                    <RotateCcw size={13} aria-hidden="true" /> 清空 DNS 缓存
                  </button>
                  {dnsConfig && (
                    <button
                      type="button"
                      className="u5-btn u5-btn-ghost"
                      disabled={isBusy}
                      onClick={() => {
                        setDnsDraft(dnsDraftFrom(dnsConfig));
                        setDnsFormError('');
                        setUpstreamTest(null);
                      }}
                    >
                      重置表单
                    </button>
                  )}
                  <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>
                    {busyAction === 'save-dns' ? '保存并核验中…' : '保存上游与缓存配置'}
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* 3. 过滤订阅 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-tab-filters`}
            hidden={tab !== 'filters'}
            className={s.panel}
          >
            {!filtering ? (
              <div className={`u5-panel ${s.sectionPanel}`}>
                <p className={s.empty}>当前未能读取过滤订阅数据。</p>
              </div>
            ) : (
              <>
                <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleSaveFilteringGlobal} aria-label="过滤订阅全局配置">
                  <div className={s.sectionHead}>
                    <div className={s.sectionHeadText}>
                      <h3 className="u5-sec-title">过滤总开关与自动更新</h3>
                      <span className={`${s.sectionSub} u5-mono`}>
                        拦截订阅 {filtering.filters.filter((f) => f.enabled).length}/{filtering.filters.length} 启用 ·
                        白名单订阅 {filtering.whitelistFilters.filter((f) => f.enabled).length}/{filtering.whitelistFilters.length} 启用
                      </span>
                    </div>
                  </div>
                  <div className={s.grid2}>
                    <label className={s.checkboxLabel}>
                      <input
                        type="checkbox"
                        checked={filterGlobalEnabled}
                        disabled={isBusy}
                        onChange={(event) => setFilterGlobalEnabled(event.target.checked)}
                      />
                      启用过滤器（订阅列表与自定义规则）
                    </label>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-filter-interval`}>自动更新周期</label>
                      <select
                        id={`${idPrefix}-filter-interval`}
                        className="u5-select"
                        value={filterInterval}
                        disabled={isBusy}
                        onChange={(event) => setFilterInterval(Number(event.target.value))}
                      >
                        {FILTER_INTERVAL_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className={s.buttonRow}>
                    <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>保存过滤总设置</button>
                    <button type="button" className="u5-btn u5-btn-secondary" disabled={isBusy} onClick={() => triggerRefreshFilters(false)}>
                      <RefreshCw size={13} aria-hidden="true" /> 刷新拦截订阅
                    </button>
                    <button type="button" className="u5-btn u5-btn-secondary" disabled={isBusy} onClick={() => triggerRefreshFilters(true)}>
                      <RefreshCw size={13} aria-hidden="true" /> 刷新白名单订阅
                    </button>
                  </div>
                </form>

                <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleAddFilter} aria-label="添加过滤订阅">
                  <div className={s.sectionHead}>
                    <div className={s.sectionHeadText}>
                      <h3 className="u5-sec-title">添加远程订阅列表</h3>
                      <span className={s.sectionSub}>仅允许 http:// 或 https:// 远程规则源</span>
                    </div>
                  </div>
                  <div className={s.grid3}>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-new-filter-name`}>订阅名称</label>
                      <input
                        id={`${idPrefix}-new-filter-name`}
                        className="u5-input"
                        value={newFilterName}
                        disabled={isBusy}
                        placeholder="例如：Anti-AD"
                        onChange={(event) => {
                          setNewFilterName(event.target.value);
                          setFilterFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-new-filter-url`}>订阅地址（URL）</label>
                      <input
                        id={`${idPrefix}-new-filter-url`}
                        className={`u5-input ${s.mono}`}
                        type="url"
                        inputMode="url"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={newFilterUrl}
                        disabled={isBusy}
                        placeholder="https://example.com/list.txt"
                        onChange={(event) => {
                          setNewFilterUrl(event.target.value);
                          setFilterFormError('');
                        }}
                      />
                    </div>
                    <div className={s.field}>
                      <label htmlFor={`${idPrefix}-new-filter-type`}>订阅类型</label>
                      <select
                        id={`${idPrefix}-new-filter-type`}
                        className="u5-select"
                        value={newFilterWhitelist ? 'whitelist' : 'block'}
                        disabled={isBusy}
                        onChange={(event) => setNewFilterWhitelist(event.target.value === 'whitelist')}
                      >
                        <option value="block">拦截黑名单</option>
                        <option value="whitelist">允许白名单</option>
                      </select>
                    </div>
                  </div>
                  {filterFormError && <div className="u5-alert u5-alert-bad" role="alert"><span>{filterFormError}</span></div>}
                  <div className={s.buttonRow}>
                    <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>
                      <Plus size={13} aria-hidden="true" /> 添加订阅
                    </button>
                  </div>
                </form>

                {editingFilter && (
                  <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleSaveEditedFilter} aria-label="编辑订阅">
                    <div className={s.sectionHead}>
                      <div className={s.sectionHeadText}>
                        <h3 className="u5-sec-title">编辑订阅：{editingFilter.name}</h3>
                        <span className={s.sectionSub}>{editingFilter.whitelist ? '白名单订阅' : '拦截订阅'}</span>
                      </div>
                    </div>
                    <div className={s.grid2}>
                      <div className={s.field}>
                        <label htmlFor={`${idPrefix}-edit-filter-name`}>订阅名称</label>
                        <input
                          id={`${idPrefix}-edit-filter-name`}
                          className="u5-input"
                          value={editingFilter.name}
                          disabled={isBusy}
                          onChange={(event) => setEditingFilter({ ...editingFilter, name: event.target.value })}
                        />
                      </div>
                      <div className={s.field}>
                        <label htmlFor={`${idPrefix}-edit-filter-url`}>订阅地址</label>
                        <input
                          id={`${idPrefix}-edit-filter-url`}
                          className={`u5-input ${s.mono}`}
                          type="url"
                          inputMode="url"
                          autoCapitalize="none"
                          spellCheck={false}
                          value={editingFilter.url}
                          disabled={isBusy}
                          onChange={(event) => setEditingFilter({ ...editingFilter, url: event.target.value })}
                        />
                      </div>
                    </div>
                    <div className={s.buttonRow}>
                      <button type="button" className="u5-btn u5-btn-secondary" disabled={isBusy} onClick={() => setEditingFilter(null)}>取消</button>
                      <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>保存订阅修改</button>
                    </div>
                  </form>
                )}

                {([
                  { title: '拦截黑名单订阅', items: filtering.filters },
                  { title: '允许白名单订阅', items: filtering.whitelistFilters },
                ] as const).map((group) => (
                  <div key={group.title} className={`u5-panel ${s.sectionPanel}`}>
                    <div className={s.sectionHead}>
                      <h3 className="u5-sec-title">{group.title}</h3>
                      <span className={`${s.sectionSub} u5-mono`}>{group.items.length} 个订阅</span>
                    </div>
                    {group.items.length === 0 ? (
                      <p className={s.empty}>暂无订阅列表</p>
                    ) : (
                      <div className={s.tableScroll}>
                        <table className="u5-table">
                          <thead>
                            <tr>
                              <th>订阅名称与地址</th>
                              <th>状态</th>
                              <th>规则数</th>
                              <th>上次更新</th>
                              <th>操作</th>
                            </tr>
                          </thead>
                          <tbody>
                            {group.items.map((item) => (
                              <tr key={`${item.whitelist ? 'w' : 'b'}-${item.url}`}>
                                <td>
                                  <div className={s.tableCellTitle}>{item.name}</div>
                                  <div className={`${s.tableCellSub} ${s.mono}`}>{item.url}</div>
                                </td>
                                <td>
                                  <span className={`u5-badge ${item.enabled ? s.badgeOk : s.badgeNeutral}`}>
                                    {item.enabled ? '已启用' : '已停用'}
                                  </span>
                                </td>
                                <td className="u5-mono">{item.rulesCount.toLocaleString('zh-CN')}</td>
                                <td className="u5-mono">{formatDateTime(item.lastUpdated)}</td>
                                <td>
                                  <div className={s.tableActions}>
                                    <button
                                      type="button"
                                      className={`u5-btn u5-btn-secondary ${s.compactAction}`}
                                      disabled={isBusy}
                                      onClick={() => toggleFilterEnabled(item)}
                                    >
                                      {item.enabled ? '停用' : '启用'}
                                    </button>
                                    <button
                                      type="button"
                                      className={`u5-btn u5-btn-secondary ${s.compactAction}`}
                                      disabled={isBusy}
                                      onClick={() => setEditingFilter({
                                        targetUrl: item.url,
                                        whitelist: item.whitelist,
                                        name: item.name,
                                        url: item.url,
                                        enabled: item.enabled,
                                      })}
                                    >
                                      编辑
                                    </button>
                                    <button
                                      type="button"
                                      className={`u5-btn u5-btn-danger ${s.compactAction}`}
                                      disabled={isBusy}
                                      onClick={() => triggerRemoveFilter(item)}
                                    >
                                      <Trash2 size={12} aria-hidden="true" /> 删除
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>

          {/* 4. 自定义规则 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-tab-rules`}
            hidden={tab !== 'rules'}
            className={s.panel}
          >
            <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleCheckHost} aria-label="测试域名过滤命中">
              <div className={s.sectionHead}>
                <div className={s.sectionHeadText}>
                  <h3 className="u5-sec-title">实时规则测试</h3>
                  <span className={s.sectionSub}>调用 AdGuard Home check_host 检查当前订阅与自定义规则命中情况</span>
                </div>
              </div>
              <div className={s.inlineFormBar}>
                <label className={`u5-search ${s.inlineSearch}`}>
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label="待测试域名"
                    placeholder="输入域名或网址，例如 ads.example.com"
                    value={checkHostInput}
                    disabled={isBusy}
                    onChange={(event) => {
                      setCheckHostInput(event.target.value);
                      setCheckHostError('');
                    }}
                  />
                </label>
                <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy || !checkHostInput.trim()}>
                  <Search size={13} aria-hidden="true" /> 测试域名
                </button>
              </div>
              {checkHostError && <div className="u5-alert u5-alert-bad" role="alert"><span>{checkHostError}</span></div>}
              {checkHostResult && (
                <div className={`u5-tile-soft ${s.softRow}`}>
                  <div className={s.rowMain}>
                    <div className={s.rowTitle}>
                      <span className={s.mono}>{checkHostResult.domain}</span>
                      <span className={`u5-badge ${
                        isBlockedReason(checkHostResult.reason)
                          ? s.badgeBad
                          : isAllowedReason(checkHostResult.reason)
                            ? s.badgeOk
                            : s.badgeNeutral
                      }`}>
                        {reasonLabel(checkHostResult.reason)}
                      </span>
                    </div>
                    <div className={s.rowMeta}>
                      命中规则：{checkHostResult.rule || '无'}
                      {checkHostResult.cname ? ` · CNAME ${checkHostResult.cname}` : ''}
                      {checkHostResult.ipAddresses.length > 0 ? ` · IP ${checkHostResult.ipAddresses.join(', ')}` : ''}
                    </div>
                  </div>
                  <Link className="u5-btn u5-btn-secondary" href={traceHref(checkHostResult.domain)} prefetch={false}>
                    链路分析 <ExternalLink size={12} aria-hidden="true" />
                  </Link>
                </div>
              )}
            </form>

            <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleSaveRules} aria-label="自定义过滤规则编辑">
              <div className={s.sectionHead}>
                <div className={s.sectionHeadText}>
                  <h3 className="u5-sec-title">自定义过滤规则</h3>
                  <span className={`${s.sectionSub} u5-mono`}>
                    共 {parsedRules.lines.length} 行 · 有效规则 {parsedRules.activeCount} 条（支持 ||domain^、@@||domain^、! 注释）
                  </span>
                </div>
              </div>

              <div className={s.inlineFormBar}>
                <input
                  type="text"
                  className={`u5-input ${s.inlineInput} ${s.mono}`}
                  inputMode="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label="快捷生成规则域名"
                  placeholder="输入域名快速生成拦截或放行规则"
                  value={quickRuleDomain}
                  disabled={isBusy}
                  onChange={(event) => {
                    setQuickRuleDomain(event.target.value);
                    setRulesFormError('');
                  }}
                />
                <button type="button" className="u5-btn u5-btn-danger" disabled={isBusy} onClick={() => appendQuickDraftRule('block')}>
                  追加拦截 ||^
                </button>
                <button type="button" className="u5-btn u5-btn-secondary" disabled={isBusy} onClick={() => appendQuickDraftRule('allow')}>
                  追加放行 @@||^
                </button>
              </div>

              <div className={s.field}>
                <label htmlFor={`${idPrefix}-user-rules`}>规则内容（每行一条）</label>
                <textarea
                  id={`${idPrefix}-user-rules`}
                  rows={12}
                  className={`u5-textarea ${s.mono}`}
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={isBusy}
                  value={rulesText}
                  onChange={(event) => {
                    setRulesText(event.target.value);
                    setRulesFormError('');
                  }}
                />
              </div>

              {rulesFormError && <div className="u5-alert u5-alert-bad" role="alert"><span>{rulesFormError}</span></div>}

              <div className={s.buttonRow}>
                {filtering && (
                  <button
                    type="button"
                    className="u5-btn u5-btn-ghost"
                    disabled={isBusy}
                    onClick={() => {
                      setRulesText(filtering.userRules.join('\n'));
                      setRulesFormError('');
                    }}
                  >
                    还原已生效内容
                  </button>
                )}
                <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>
                  <ListChecks size={13} aria-hidden="true" /> 保存自定义规则
                </button>
              </div>
            </form>
          </div>

          {/* 5. 查询日志 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-tab-querylog`}
            hidden={tab !== 'querylog'}
            className={s.panel}
          >
            <div className={`u5-panel ${s.sectionPanel}`}>
              <div className={s.sectionHead}>
                <div className={s.sectionHeadText}>
                  <h3 className="u5-sec-title">实时查询日志</h3>
                  <span className={s.sectionSub}>点击域名进入链路分析，点击客户端进入设备访问分析</span>
                </div>
              </div>
              <search>
                <form
                  className={s.inlineFormBar}
                  onSubmit={(event) => {
                    event.preventDefault();
                    void loadQueryLog(false);
                  }}
                >
                  <label className={`u5-search ${s.inlineSearch}`}>
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="按域名或客户端搜索查询日志"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="搜索域名或客户端 IP…"
                      value={logSearch}
                      onChange={(event) => setLogSearch(event.target.value)}
                    />
                  </label>
                  <select
                    className="u5-select"
                    aria-label="按响应状态筛选"
                    value={logStatus}
                    onChange={(event) => setLogStatus(event.target.value as AdGuardQueryLogStatusFilter)}
                  >
                    {QUERYLOG_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  <select
                    className="u5-select"
                    aria-label="每页显示条数"
                    value={logLimit}
                    onChange={(event) => setLogLimit(Number(event.target.value))}
                  >
                    {[25, 50, 100].map((size) => (
                      <option key={size} value={size}>{size} 条 / 页</option>
                    ))}
                  </select>
                  <button type="submit" className="u5-btn u5-btn-primary" disabled={logLoading}>
                    <Filter size={13} aria-hidden="true" /> {logLoading ? '查询中…' : '查询'}
                  </button>
                  {(logSearch || logStatus !== 'all') && (
                    <button
                      type="button"
                      className="u5-btn u5-btn-ghost"
                      disabled={logLoading}
                      onClick={() => {
                        setLogSearch('');
                        setLogStatus('all');
                      }}
                    >
                      清空筛选
                    </button>
                  )}
                </form>
              </search>

              {logError && <div className="u5-alert u5-alert-bad" role="alert"><span>{logError}</span></div>}

              <div className={s.tableScroll} tabIndex={0} role="region" aria-label="AdGuard Home 查询日志表">
                <table className="u5-table">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>域名</th>
                      <th>类型</th>
                      <th>客户端</th>
                      <th>过滤状态</th>
                      <th>上游 / 应答</th>
                      <th>耗时</th>
                      <th>快捷规则</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logItems.length === 0 ? (
                      <tr>
                        <td colSpan={8}>
                          {logLoading ? <ConsoleLoading label="正在加载查询日志" /> : <p className={s.empty}>当前条件下没有查询日志记录</p>}
                        </td>
                      </tr>
                    ) : logItems.map((row, idx) => (
                      <tr key={`${row.time}-${row.domain}-${row.client}-${idx}`}>
                        <td className={s.mono}>{formatTimeShort(row.time)}</td>
                        <td>
                          {row.domain ? (
                            <Link
                              href={traceHref(row.domain, row.client)}
                              prefetch={false}
                              className={`${s.tableLink} ${s.mono}`}
                              title="跳转链路分析"
                            >
                              {row.domain}
                            </Link>
                          ) : '—'}
                        </td>
                        <td className={s.mono}>{row.type || '—'}</td>
                        <td>
                          {row.client ? (
                            <Link href={deviceHref(row.client)} prefetch={false} className={s.tableLink} title="查看设备访问分析">
                              {row.clientName ? `${row.clientName} (${row.client})` : row.client}
                            </Link>
                          ) : '—'}
                        </td>
                        <td>
                          <span className={`u5-badge ${
                            isBlockedReason(row.reason)
                              ? s.badgeBad
                              : isAllowedReason(row.reason)
                                ? s.badgeOk
                                : s.badgeNeutral
                          }`}>
                            {reasonLabel(row.reason)}
                          </span>
                          {row.status && <div className={s.tableCellSub}>{row.status}</div>}
                        </td>
                        <td>
                          <div className={s.mono}>{row.cached ? '缓存命中' : (row.upstream || '—')}</div>
                          {row.answerSummary && <div className={s.tableCellSub}>{row.answerSummary}</div>}
                        </td>
                        <td className={s.mono}>{row.elapsedMs.toFixed(1)} ms</td>
                        <td>
                          {row.domain && (
                            <div className={s.tableActions}>
                              <button
                                type="button"
                                className={`u5-btn u5-btn-danger ${s.compactAction}`}
                                disabled={isBusy}
                                onClick={() => quickAppendRuleFromLog(row.domain, 'block')}
                              >
                                拦截
                              </button>
                              <button
                                type="button"
                                className={`u5-btn u5-btn-secondary ${s.compactAction}`}
                                disabled={isBusy}
                                onClick={() => quickAppendRuleFromLog(row.domain, 'allow')}
                              >
                                放行
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {logOldest && (
                <div className={s.buttonRow}>
                  <button
                    type="button"
                    className="u5-btn u5-btn-secondary"
                    disabled={logLoading}
                    onClick={() => void loadQueryLog(true, logOldest)}
                  >
                    <ScrollText size={13} aria-hidden="true" /> {logLoading ? '加载中…' : '加载更早记录'}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 6. 客户端 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-tab-clients`}
            hidden={tab !== 'clients'}
            className={s.panel}
          >
            {!clients ? (
              <div className={`u5-panel ${s.sectionPanel}`}>
                <p className={s.empty}>当前未能读取客户端配置。</p>
              </div>
            ) : (
              <>
                <div className={`u5-panel ${s.sectionPanel}`}>
                  <div className={s.sectionHead}>
                    <h3 className="u5-sec-title">持久化客户端（{clients.clients.length}）</h3>
                    <button
                      type="button"
                      className="u5-btn u5-btn-primary"
                      disabled={isBusy}
                      onClick={() => {
                        setClientDraft(emptyClientDraft());
                        setClientFormError('');
                        setClientFormOpen(true);
                      }}
                    >
                      <Plus size={13} aria-hidden="true" /> 新增客户端
                    </button>
                  </div>

                  {clientFormOpen && (
                    <form className={`u5-tile-soft ${s.nestedPanel}`} onSubmit={handleSaveClient} aria-label="编辑 AdGuard Home 客户端">
                      <div className={s.sectionHead}>
                        <h4 className="u5-sec-title">{clientDraft.originalName ? `编辑客户端：${clientDraft.originalName}` : '新增自定义客户端'}</h4>
                      </div>
                      <div className={s.grid2}>
                        <div className={s.field}>
                          <label htmlFor={`${idPrefix}-client-name`}>客户端名称</label>
                          <input
                            id={`${idPrefix}-client-name`}
                            className="u5-input"
                            value={clientDraft.name}
                            disabled={isBusy}
                            placeholder="例如：客厅 Apple TV"
                            onChange={(event) => {
                              setClientDraft({ ...clientDraft, name: event.target.value });
                              setClientFormError('');
                            }}
                          />
                        </div>
                        <div className={s.field}>
                          <label htmlFor={`${idPrefix}-client-tags`}>
                            标签（逗号分隔{clients.supportedTags.length > 0 ? `，可选：${clients.supportedTags.slice(0, 6).join(' / ')}` : ''}）
                          </label>
                          <input
                            id={`${idPrefix}-client-tags`}
                            className="u5-input"
                            value={clientDraft.tags}
                            disabled={isBusy}
                            placeholder="例如：device_tv, user_regular"
                            onChange={(event) => setClientDraft({ ...clientDraft, tags: event.target.value })}
                          />
                        </div>
                        <div className={s.field}>
                          <label htmlFor={`${idPrefix}-client-ids`}>标识符（IP / CIDR / MAC / ClientID，每行或逗号分隔）</label>
                          <textarea
                            id={`${idPrefix}-client-ids`}
                            rows={3}
                            className={`u5-textarea ${s.mono}`}
                            autoCapitalize="none"
                            spellCheck={false}
                            disabled={isBusy}
                            value={clientDraft.ids}
                            onChange={(event) => {
                              setClientDraft({ ...clientDraft, ids: event.target.value });
                              setClientFormError('');
                            }}
                          />
                        </div>
                        <div className={s.field}>
                          <label htmlFor={`${idPrefix}-client-upstreams`}>独立上游 DNS（留空则使用全局上游，每行一条）</label>
                          <textarea
                            id={`${idPrefix}-client-upstreams`}
                            rows={3}
                            className={`u5-textarea ${s.mono}`}
                            autoCapitalize="none"
                            spellCheck={false}
                            disabled={isBusy}
                            value={clientDraft.upstreams}
                            onChange={(event) => setClientDraft({ ...clientDraft, upstreams: event.target.value })}
                          />
                        </div>
                      </div>

                      <div className={s.checkboxRow}>
                        <label className={s.checkboxLabel}>
                          <input
                            type="checkbox"
                            checked={clientDraft.useGlobalSettings}
                            disabled={isBusy}
                            onChange={(event) => setClientDraft({ ...clientDraft, useGlobalSettings: event.target.checked })}
                          />
                          使用全局过滤设置
                        </label>
                        <label className={s.checkboxLabel}>
                          <input
                            type="checkbox"
                            checked={clientDraft.ignoreQuerylog}
                            disabled={isBusy}
                            onChange={(event) => setClientDraft({ ...clientDraft, ignoreQuerylog: event.target.checked })}
                          />
                          忽略查询日志
                        </label>
                        <label className={s.checkboxLabel}>
                          <input
                            type="checkbox"
                            checked={clientDraft.ignoreStatistics}
                            disabled={isBusy}
                            onChange={(event) => setClientDraft({ ...clientDraft, ignoreStatistics: event.target.checked })}
                          />
                          忽略统计计数
                        </label>
                      </div>

                      {!clientDraft.useGlobalSettings && (
                        <div className={s.checkboxRow}>
                          <label className={s.checkboxLabel}>
                            <input
                              type="checkbox"
                              checked={clientDraft.filteringEnabled}
                              disabled={isBusy}
                              onChange={(event) => setClientDraft({ ...clientDraft, filteringEnabled: event.target.checked })}
                            />
                            启用规则过滤
                          </label>
                          <label className={s.checkboxLabel}>
                            <input
                              type="checkbox"
                              checked={clientDraft.safebrowsingEnabled}
                              disabled={isBusy}
                              onChange={(event) => setClientDraft({ ...clientDraft, safebrowsingEnabled: event.target.checked })}
                            />
                            安全浏览保护
                          </label>
                          <label className={s.checkboxLabel}>
                            <input
                              type="checkbox"
                              checked={clientDraft.parentalEnabled}
                              disabled={isBusy}
                              onChange={(event) => setClientDraft({ ...clientDraft, parentalEnabled: event.target.checked })}
                            />
                            家长控制
                          </label>
                        </div>
                      )}

                      {clientFormError && <div className="u5-alert u5-alert-bad" role="alert"><span>{clientFormError}</span></div>}

                      <div className={s.buttonRow}>
                        <button
                          type="button"
                          className="u5-btn u5-btn-secondary"
                          disabled={isBusy}
                          onClick={() => {
                            setClientFormOpen(false);
                            setClientFormError('');
                          }}
                        >
                          取消
                        </button>
                        <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>
                          {clientDraft.originalName ? '保存客户端修改' : '确认添加客户端'}
                        </button>
                      </div>
                    </form>
                  )}

                  {clients.clients.length === 0 ? (
                    <p className={s.empty}>尚未配置自定义持久化客户端，所有设备均使用全局策略。</p>
                  ) : (
                    <div className={s.itemList}>
                      {clients.clients.map((item) => (
                        <div key={item.name} className={`u5-tile-soft ${s.softRow}`}>
                          <div className={s.rowMain}>
                            <div className={s.rowTitle}>
                              <Laptop size={13} aria-hidden="true" />
                              <span>{item.name}</span>
                              <span className={`u5-badge ${item.useGlobalSettings ? s.badgeNeutral : s.badgeWarn}`}>
                                {item.useGlobalSettings ? '跟随全局' : item.filteringEnabled ? '独立过滤开启' : '独立过滤关闭'}
                              </span>
                              {item.upstreams.length > 0 && (
                                <span className={`u5-badge ${s.badgeOk}`}>独立上游 {item.upstreams.length} 条</span>
                              )}
                              {item.ignoreQuerylog && <span className={`u5-badge ${s.badgeNeutral}`}>不记日志</span>}
                            </div>
                            <div className={`${s.rowMeta} ${s.mono}`}>{item.ids.join(' · ')}</div>
                            {item.tags.length > 0 && (
                              <div className={s.rowMeta}>标签：{item.tags.join(' / ')}</div>
                            )}
                          </div>
                          <div className={s.buttonRow}>
                            <button
                              type="button"
                              className="u5-btn u5-btn-secondary"
                              disabled={isBusy}
                              onClick={() => {
                                setClientDraft(clientDraftFrom(item));
                                setClientFormError('');
                                setClientFormOpen(true);
                              }}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className="u5-btn u5-btn-danger"
                              disabled={isBusy}
                              onClick={() => triggerDeleteClient(item)}
                            >
                              <Trash2 size={12} aria-hidden="true" /> 删除
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {clients.autoClients.length > 0 && (
                  <div className={`u5-panel ${s.sectionPanel}`}>
                    <div className={s.sectionHead}>
                      <div className={s.sectionHeadText}>
                        <h3 className="u5-sec-title">已自动发现客户端（{clients.autoClients.length}）</h3>
                        <span className={s.sectionSub}>可一键带入 IP 创建独立过滤/上游策略</span>
                      </div>
                    </div>
                    <div className={s.itemList}>
                      {clients.autoClients.slice(0, 30).map((auto) => (
                        <div key={`${auto.ip}-${auto.source}`} className={`u5-tile-soft ${s.softRow}`}>
                          <div className={s.rowMain}>
                            <div className={s.rowTitle}>
                              <span>{auto.name || auto.ip}</span>
                              <span className={`u5-badge ${s.badgeNeutral} ${s.mono}`}>{auto.ip}</span>
                              {auto.source && <span className={`u5-badge ${s.badgeNeutral}`}>{auto.source}</span>}
                            </div>
                          </div>
                          <div className={s.buttonRow}>
                            <Link href={deviceHref(auto.ip)} prefetch={false} className="u5-btn u5-btn-secondary">
                              设备访问 <ExternalLink size={12} aria-hidden="true" />
                            </Link>
                            <button
                              type="button"
                              className="u5-btn u5-btn-secondary"
                              disabled={isBusy}
                              onClick={() => {
                                setClientDraft({
                                  ...emptyClientDraft(),
                                  name: auto.name || auto.ip,
                                  ids: auto.ip,
                                });
                                setClientFormError('');
                                setClientFormOpen(true);
                              }}
                            >
                              转为自定义客户端
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/* ==================== ChinaDNS-NG 统一设置区 ==================== */

type ChinaDnsTab = 'upstreams' | 'domains';

interface ChinaDnsDraft {
  chinaDns: string;
  trustDns: string;
  timeoutSec: string;
  cache: string;
  cacheStale: string;
}

function chinaDnsDraftFrom(status: ChinaDnsStatus): ChinaDnsDraft {
  return {
    chinaDns: status.chinaDns.join('\n'),
    trustDns: status.trustDns.join('\n'),
    timeoutSec: String(status.timeoutSec),
    cache: String(status.cache),
    cacheStale: String(status.cacheStale),
  };
}

function broadcastChinaDnsUpdate(status: ChinaDnsStatus): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ChinaDnsStatus>(CHINADNS_SYNC_EVENT, { detail: status }));
}

function ChinaDnsSettingsSection() {
  const [tab, setTab] = useState<ChinaDnsTab>('domains');
  const [overview, setOverview] = useState<ChinaDnsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [recovery, setRecovery] = useState<RecoveryAction | null>(null);
  const [confirmSpec, setConfirmSpec] = useState<ConfirmSpec | null>(null);

  // 上游与缓存表单
  const [draft, setDraft] = useState<ChinaDnsDraft | null>(null);
  const [configFormError, setConfigFormError] = useState('');

  // 分流域名检测与管理
  const [checkInput, setCheckInput] = useState('');
  const [checkResult, setCheckResult] = useState<ChinaDnsDomainCheck | null>(null);
  const [checkError, setCheckError] = useState('');
  const [newDomain, setNewDomain] = useState('');
  const [domainFormError, setDomainFormError] = useState('');
  const [domainSearch, setDomainSearch] = useState('');

  const idPrefix = useId();

  const applyOverview = useCallback((next: ChinaDnsOverview, preserveDraft = false, broadcast = false) => {
    setOverview(next);
    if (!preserveDraft) setDraft(chinaDnsDraftFrom(next.status));
    if (broadcast) broadcastChinaDnsUpdate(next.status);
  }, []);

  const loadOverview = useCallback(async (preserveDraft = false) => {
    setLoading(true);
    setError('');
    try {
      const data = await apiJson<ChinaDnsOverview>('/api/netdash/dns/chinadns');
      applyOverview(data, preserveDraft, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法读取 ChinaDNS-NG 配置');
    } finally {
      setLoading(false);
    }
  }, [applyOverview]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadOverview(false);
    }, 0);
    const onExternalUpdate = (event: Event) => {
      const detail = (event as CustomEvent<ChinaDnsStatus>).detail;
      if (detail && typeof detail === 'object') {
        setOverview((prev) => (prev ? { ...prev, status: detail, sampledAt: Date.now() } : prev));
      }
    };
    window.addEventListener(CHINADNS_SYNC_EVENT, onExternalUpdate);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(CHINADNS_SYNC_EVENT, onExternalUpdate);
    };
  }, [loadOverview]);

  const postChinaDns = useCallback(async <T,>(payload: Record<string, unknown>, label: string): Promise<T> => {
    setBusyAction(label);
    setError('');
    setNotice('');
    try {
      return await apiJson<T>('/api/netdash/dns/chinadns', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } finally {
      setBusyAction('');
    }
  }, []);

  const openConfirm = useCallback((spec: Omit<ConfirmSpec, 'onConfirm'>, task: () => Promise<void>) => {
    setConfirmSpec({
      ...spec,
      onConfirm: async () => {
        try {
          await task();
          setConfirmSpec(null);
        } catch (err) {
          setConfirmSpec(null);
          setError(err instanceof Error ? err.message : '执行失败，请刷新核对 ChinaDNS-NG 当前状态');
        }
      },
    });
  }, []);

  const triggerRestart = () => {
    const isRunning = Boolean(overview?.status.running);
    openConfirm(
      {
        title: isRunning ? '重启 OpenWrt ChinaDNS-NG 服务？' : '启动并恢复 ChinaDNS-NG 服务？',
        description: '路由器将重启 ChinaDNS-NG 进程并核验进程存活与监听端口。',
        impact: '重启期间局域网 DNS 分流解析可能短暂中断 1–2 秒。',
        confirmLabel: isRunning ? '确认重启' : '确认重启恢复',
        danger: !isRunning,
      },
      async () => {
        const res = await postChinaDns<{ message: string; overview: ChinaDnsOverview }>({ action: 'restart' }, 'restart');
        applyOverview(res.overview, true, true);
        setNotice(res.message);
        setRecovery(null);
      },
    );
  };

  const restorePreviousChinaDns = useCallback((previous: ChinaDnsStatus) => {
    openConfirm(
      {
        title: '恢复修改前的 ChinaDNS-NG 配置？',
        description: '将写回修改前的国内 DNS、代理域名上游、超时与缓存参数并重启服务。',
        diff: [
          { label: '国内 DNS', value: previous.chinaDns.join(' · ') },
          { label: '代理上游', value: previous.trustDns.join(' · ') },
          { label: '超时 / 缓存', value: `${previous.timeoutSec}s · ${previous.cache} 条 · 过期 ${previous.cacheStale}s` },
        ],
        confirmLabel: '确认恢复并重启',
      },
      async () => {
        const res = await postChinaDns<{ message: string; overview: ChinaDnsOverview }>({
          action: 'configure',
          chinaDns: previous.chinaDns,
          trustDns: previous.trustDns,
          timeoutSec: previous.timeoutSec,
          cache: previous.cache,
          cacheStale: previous.cacheStale,
        }, 'restore-config');
        applyOverview(res.overview, false, true);
        setNotice('已恢复修改前的 ChinaDNS-NG 配置并完成重启校验');
        setRecovery(null);
      },
    );
  }, [applyOverview, openConfirm, postChinaDns]);

  const handleSaveConfig = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft) return;
    const chinaDns = splitTokens(draft.chinaDns);
    const trustDns = splitTokens(draft.trustDns);
    if (!chinaDns.length || chinaDns.length > 4 || !chinaDns.every(isValidChinaDnsUpstream)) {
      setConfigFormError('国内 DNS 请填写 1–4 个合法 IPv4 或 IPv4#端口（例如 223.5.5.5 或 119.29.29.29#53）');
      return;
    }
    if (!trustDns.length || trustDns.length > 4 || !trustDns.every(isValidChinaDnsUpstream)) {
      setConfigFormError('代理域名上游请填写 1–4 个合法 IPv4 或 IPv4#端口（例如 127.0.0.1#1053）');
      return;
    }
    if (!isIntegerInRange(draft.timeoutSec, 1, 10)) {
      setConfigFormError('超时时间需为 1–10 之间的整数秒');
      return;
    }
    if (!isIntegerInRange(draft.cache, 0, 65536)) {
      setConfigFormError('缓存容量需为 0–65536 之间的整数（0 表示关闭）');
      return;
    }
    if (!isIntegerInRange(draft.cacheStale, 0, 604800)) {
      setConfigFormError('缓存过期时间需为 0–604800 之间的整数秒');
      return;
    }
    setConfigFormError('');
    const nextPayload = {
      chinaDns,
      trustDns,
      timeoutSec: Number(draft.timeoutSec),
      cache: Number(draft.cache),
      cacheStale: Number(draft.cacheStale),
    };
    openConfirm(
      {
        title: '保存 ChinaDNS-NG 配置并重启？',
        description: '路由器将原子写入配置文件并重启 ChinaDNS-NG；若重启失败会自动回滚至原配置。',
        impact: '重启期间约 1–2 秒内 DNS 请求可能重试一次。',
        diff: [
          { label: '国内 DNS', value: chinaDns.join(' · ') },
          { label: '代理上游', value: trustDns.join(' · ') },
          { label: '超时 / 缓存', value: `${nextPayload.timeoutSec}s · 缓存 ${nextPayload.cache} 条 · 过期 ${nextPayload.cacheStale}s` },
        ],
        confirmLabel: '确认保存并重启',
      },
      async () => {
        const res = await postChinaDns<{
          message: string;
          overview: ChinaDnsOverview;
          previous: ChinaDnsStatus | null;
        }>({
          action: 'configure',
          ...nextPayload,
        }, 'save-config');
        applyOverview(res.overview, false, true);
        setNotice(res.message);
        setRecovery(
          res.previous
            ? { label: '恢复修改前配置', onTrigger: () => restorePreviousChinaDns(res.previous!) }
            : null,
        );
      },
    );
  };

  const handleCheckDomain = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const host = normalizeDomainInput(checkInput);
    if (!host) {
      setCheckError('请输入有效域名或 HTTP(S) 网址');
      return;
    }
    setCheckError('');
    setCheckResult(null);
    try {
      const checked = await postChinaDns<ChinaDnsDomainCheck>({
        action: 'check-domain',
        domain: host,
      }, 'check-domain');
      setCheckResult(checked);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : '检查域名分流规则失败');
    }
  };

  const triggerRemoveDomain = useCallback((item: ChinaDnsManagedDomain) => {
    openConfirm(
      {
        title: `移除托管分流域名 ${item.domain}？`,
        description: '移除后该域名及子域名的 DNS 请求将恢复走默认国内策略（chn），除非被其他内置 gfwlist 父域覆盖。',
        impact: item.linkedPolicy
          ? `注意：该域名同时关联了 Mihomo 策略组「${item.linkedPolicy}」，撤销将一并移除该 DNS 分流与策略规则（如需仅调整策略请前往链路分析）。`
          : '路由器将在移除后自动重启 ChinaDNS-NG（约 1–2 秒），失败时自动回滚。',
        confirmLabel: '确认移除',
        danger: true,
      },
      async () => {
        const res = await postChinaDns<{
          message: string;
          domain: string;
          linkedPolicy: string | null;
          overview: ChinaDnsOverview;
        }>({
          action: 'remove-domain',
          domain: item.domain,
        }, 'remove-domain');
        applyOverview(res.overview, true, true);
        setNotice(res.message);
        if (!res.linkedPolicy) {
          setRecovery({
            label: `撤销移除（重新加入 ${res.domain}）`,
            onTrigger: () => openConfirm(
              {
                title: `重新加入分流域名 ${res.domain}？`,
                description: '将重新把该域名加入 ChinaDNS-NG 分流列表并重启服务。',
                confirmLabel: '确认恢复',
              },
              async () => {
                const restored = await postChinaDns<{
                  message: string;
                  overview: ChinaDnsOverview;
                }>({
                  action: 'add-domain',
                  domain: res.domain,
                }, 'restore-domain');
                applyOverview(restored.overview, true, true);
                setNotice(`已恢复分流域名 ${res.domain}`);
                setRecovery(null);
              },
            ),
          });
        } else {
          setRecovery(null);
        }
      },
    );
  }, [applyOverview, openConfirm, postChinaDns]);

  const handleAddDomain = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const host = normalizeDomainInput(newDomain);
    if (!host) {
      setDomainFormError('请输入有效的完整公网域名或网址（不支持 IP 或内网后缀）');
      return;
    }
    if (overview?.managedDomains.some((item) => item.domain === host)) {
      setDomainFormError(`域名 ${host} 已在 HomeOps 托管分流列表中`);
      return;
    }
    setDomainFormError('');
    openConfirm(
      {
        title: `添加分流域名 ${host}？`,
        description: '该域名及其所有子域名的 DNS 查询将交由代理域名上游（trustDns）解析，路由器将原子更新 gfwlist 并重启 ChinaDNS-NG。',
        impact: '影响全网设备。受保护域名（内网/Apple/Tailscale/直连例外）会被路由器安全拒绝，重启失败会自动回滚。',
        confirmLabel: '确认写入并重启',
      },
      async () => {
        const res = await postChinaDns<{
          message: string;
          domain: string;
          overview: ChinaDnsOverview;
        }>({
          action: 'add-domain',
          domain: host,
        }, 'add-domain');
        applyOverview(res.overview, true, true);
        setNewDomain('');
        setNotice(res.message);
        setRecovery({
          label: `撤销新增（移除 ${res.domain}）`,
          onTrigger: () => triggerRemoveDomain({ domain: res.domain, uciSection: '', linkedPolicy: null }),
        });
      },
    );
  };

  const status = overview?.status;
  const managedDomains = useMemo(() => overview?.managedDomains ?? [], [overview]);
  const filteredDomains = useMemo(() => {
    const q = domainSearch.trim().toLowerCase();
    if (!q) return managedDomains;
    return managedDomains.filter((item) =>
      item.domain.includes(q) || (item.linkedPolicy?.toLowerCase().includes(q) ?? false));
  }, [managedDomains, domainSearch]);
  const isBusy = Boolean(busyAction);

  return (
    <section className={s.root} aria-label="ChinaDNS-NG">
      <ConfirmDialog spec={confirmSpec} busy={isBusy} onClose={() => setConfirmSpec(null)} />

      {/* 顶部单条紧凑状态与操作栏 */}
      <div className={`u5-panel ${s.statusStrip}`}>
        <div className={s.statusStripMain}>
          {status ? (
            <span className={`u5-badge ${status.running ? s.badgeOk : s.badgeBad}`}>
              {status.running ? <ShieldCheck size={12} aria-hidden="true" /> : <ShieldAlert size={12} aria-hidden="true" />}
              {status.running ? '运行中' : '未运行'}
            </span>
          ) : (
            <span className={`u5-badge ${s.badgeNeutral}`}>
              {loading ? '读取中' : '状态未知'}
            </span>
          )}
          <span className={`${s.statusMeta} u5-mono`}>
            {status
              ? `PID ${status.pid ?? '—'} · 监听 ${status.listen} · ${shortChinaDnsVersion(status.version)} · GFW 列表 ${status.gfwlistCount.toLocaleString('zh-CN')} 条 · HomeOps 托管 ${managedDomains.length} 条`
              : 'OpenWrt ChinaDNS-NG 实时状态与分流配置'}
          </span>
        </div>

        <div className={s.buttonRow}>
          <Link className="u5-btn u5-btn-secondary" href={TRACE_BASE} prefetch={false}>
            链路分析 <ExternalLink size={12} aria-hidden="true" />
          </Link>
          <button type="button" className="u5-btn u5-btn-secondary" disabled={loading || isBusy} onClick={() => void loadOverview(false)}>
            <RefreshCw size={13} aria-hidden="true" /> {loading ? '读取中…' : '刷新'}
          </button>
          {status && (
            <button
              type="button"
              className={status.running ? 'u5-btn u5-btn-secondary' : 'u5-btn u5-btn-danger-solid'}
              disabled={isBusy}
              onClick={triggerRestart}
            >
              <RotateCcw size={13} aria-hidden="true" /> {busyAction === 'restart' ? '重启中…' : status.running ? '重启服务' : '重启恢复'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="u5-alert u5-alert-bad" role="alert">
          <span>{error}</span>
          <button type="button" className="u5-btn u5-btn-secondary" disabled={loading} onClick={() => void loadOverview(true)}>
            刷新核对状态
          </button>
        </div>
      )}

      {notice && (
        <div className="u5-alert u5-alert-ok" role="status">
          <span>{notice}</span>
          {recovery && (
            <button type="button" className="u5-btn u5-btn-secondary" disabled={isBusy} onClick={recovery.onTrigger}>
              <Undo2 size={13} aria-hidden="true" /> {recovery.label}
            </button>
          )}
        </div>
      )}

      {/* 紧凑运行参数摘要（补齐原旧面板运行概览） */}
      {status && (
        <dl className={s.factGrid} aria-label="ChinaDNS-NG 运行参数摘要">
          <div className={`u5-tile-soft ${s.factTile}`}>
            <dt>默认策略</dt>
            <dd>{status.defaultTag === 'chn' ? '国内 DNS（chn）' : status.defaultTag}</dd>
          </div>
          <div className={`u5-tile-soft ${s.factTile}`}>
            <dt>国内 DNS</dt>
            <dd className={s.mono}>{status.chinaDns.join(' · ') || '—'}</dd>
          </div>
          <div className={`u5-tile-soft ${s.factTile}`}>
            <dt>代理域名上游</dt>
            <dd className={s.mono}>{status.trustDns.join(' · ') || '—'}</dd>
          </div>
          <div className={`u5-tile-soft ${s.factTile}`}>
            <dt>GFW 列表文件</dt>
            <dd className={s.mono}>
              {status.gfwlistFile}
              <span className={s.factSub}>{status.gfwlistCount.toLocaleString('zh-CN')} 条</span>
            </dd>
          </div>
          <div className={`u5-tile-soft ${s.factTile}`}>
            <dt>查询超时</dt>
            <dd className="u5-mono">{status.timeoutSec} 秒</dd>
          </div>
          <div className={`u5-tile-soft ${s.factTile}`}>
            <dt>缓存容量 / 过期</dt>
            <dd className="u5-mono">
              {status.cache > 0 ? `${status.cache.toLocaleString('zh-CN')} 条` : '关闭'} · {status.cacheStale} 秒
            </dd>
          </div>
        </dl>
      )}

      {loading && !overview ? (
        <ConsoleLoading label="正在读取 ChinaDNS-NG 配置" variant="settings" />
      ) : overview && (
        <>
          <div className={s.segBar}>
            <div className={s.segScroll}>
              <div className="u5-capsule-seg" role="tablist" aria-label="ChinaDNS-NG 设置分类">
                <button
                  type="button"
                  role="tab"
                  id={`${idPrefix}-cd-domains`}
                  className={tab === 'domains' ? 'on' : ''}
                  aria-selected={tab === 'domains'}
                  onClick={() => setTab('domains')}
                >
                  分流域名 <span className={s.segCount}>{managedDomains.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  id={`${idPrefix}-cd-upstreams`}
                  className={tab === 'upstreams' ? 'on' : ''}
                  aria-selected={tab === 'upstreams'}
                  onClick={() => setTab('upstreams')}
                >
                  上游与缓存
                </button>
              </div>
            </div>
          </div>

          {/* 1. 分流域名管理 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-cd-domains`}
            hidden={tab !== 'domains'}
            className={s.panel}
          >
            <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleCheckDomain} aria-label="检查域名分流命中">
              <div className={s.sectionHead}>
                <div className={s.sectionHeadText}>
                  <h3 className="u5-sec-title">分流域名命中检测</h3>
                  <span className={s.sectionSub}>直查 OpenWrt ChinaDNS-NG 配置与 gfwlist，区分内置列表与 HomeOps 托管条目</span>
                </div>
              </div>
              <div className={s.inlineFormBar}>
                <label className={`u5-search ${s.inlineSearch}`}>
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    inputMode="url"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label="待检测域名"
                    placeholder="输入域名或网址，例如 openai.com"
                    value={checkInput}
                    disabled={isBusy}
                    onChange={(event) => {
                      setCheckInput(event.target.value);
                      setCheckError('');
                    }}
                  />
                </label>
                <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy || !checkInput.trim()}>
                  <Search size={13} aria-hidden="true" /> {busyAction === 'check-domain' ? '检查中…' : '检查命中'}
                </button>
              </div>
              {checkError && <div className="u5-alert u5-alert-bad" role="alert"><span>{checkError}</span></div>}
              {checkResult && (
                <div className={`u5-tile-soft ${s.softRow}`}>
                  <div className={s.rowMain}>
                    <div className={s.rowTitle}>
                      <span className={s.mono}>{checkResult.domain}</span>
                      <span className={`u5-badge ${checkResult.inGfwlist ? s.badgeOk : s.badgeNeutral}`}>
                        {checkResult.inGfwlist ? `命中代理上游（${checkResult.matchedGfwEntry}）` : '走默认国内 DNS（chn）'}
                      </span>
                      {checkResult.managed && <span className={`u5-badge ${s.badgeWarn}`}>HomeOps 托管：{checkResult.managed}</span>}
                    </div>
                    <div className={s.rowMeta}>
                      分流规则：{checkResult.dnsRule} · ADG 检查：{checkResult.adguard}
                      {checkResult.addresses.length > 0 ? ` · 入口解析：${checkResult.addresses.join(', ')}` : ''}
                    </div>
                  </div>
                  <div className={s.buttonRow}>
                    {!checkResult.inGfwlist && (
                      <button
                        type="button"
                        className="u5-btn u5-btn-secondary"
                        disabled={isBusy}
                        onClick={() => setNewDomain(checkResult.domain)}
                      >
                        填入添加表单
                      </button>
                    )}
                    <Link className="u5-btn u5-btn-secondary" href={traceHref(checkResult.domain)} prefetch={false}>
                      链路分析 <ExternalLink size={12} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
              )}
            </form>

            <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleAddDomain} aria-label="添加托管分流域名">
              <div className={s.sectionHead}>
                <div className={s.sectionHeadText}>
                  <h3 className="u5-sec-title">添加分流域名（写入 gfwlist → trustDns）</h3>
                  <span className={s.sectionSub}>支持输入完整公网域名或粘贴网址，自动剔除受保护域名与内网后缀</span>
                </div>
              </div>
              <div className={s.inlineFormBar}>
                <input
                  type="text"
                  className={`u5-input ${s.inlineInput} ${s.mono}`}
                  inputMode="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label="新增分流域名"
                  placeholder="例如：claude.ai 或 https://example.org"
                  value={newDomain}
                  disabled={isBusy}
                  onChange={(event) => {
                    setNewDomain(event.target.value);
                    setDomainFormError('');
                  }}
                />
                <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy || !newDomain.trim()}>
                  <Plus size={13} aria-hidden="true" /> 加入分流列表
                </button>
              </div>
              {domainFormError && <div className="u5-alert u5-alert-bad" role="alert"><span>{domainFormError}</span></div>}
            </form>

            <div className={`u5-panel ${s.sectionPanel}`}>
              <div className={s.sectionHead}>
                <div className={s.sectionHeadText}>
                  <h3 className="u5-sec-title">HomeOps 托管分流域名（{managedDomains.length}）</h3>
                  <span className={`${s.sectionSub} u5-mono`}>
                    GFW 列表总计 {overview.status.gfwlistCount.toLocaleString('zh-CN')} 条（{overview.status.gfwlistFile}）
                  </span>
                </div>
                {managedDomains.length > 0 && (
                  <label className="u5-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="筛选托管分流域名"
                      placeholder="筛选域名或策略组…"
                      value={domainSearch}
                      onChange={(event) => setDomainSearch(event.target.value)}
                    />
                  </label>
                )}
              </div>

              {overview.managedDomainsError && (
                <div className="u5-alert u5-alert-warn" role="status">
                  <span>{overview.managedDomainsError}</span>
                </div>
              )}

              {filteredDomains.length === 0 ? (
                <p className={s.empty}>
                  {managedDomains.length === 0 ? '暂无由 HomeOps 单独托管的分流域名（仍生效内置 gfwlist）' : '没有匹配的托管域名'}
                </p>
              ) : (
                <div className={s.tableScroll}>
                  <table className="u5-table">
                    <thead>
                      <tr>
                        <th>域名</th>
                        <th>分流策略</th>
                        <th>关联 Mihomo 策略</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDomains.map((item) => (
                        <tr key={item.domain}>
                          <td>
                            <span className={s.rowTitle}>
                              <Globe2 size={13} aria-hidden="true" />
                              <span className={s.mono}>{item.domain}</span>
                            </span>
                          </td>
                          <td>
                            <span className={`u5-badge ${s.badgeOk}`}>gfwlist → trustDns</span>
                          </td>
                          <td>
                            {item.linkedPolicy ? (
                              <span className={`u5-badge ${s.badgeWarn}`}>{item.linkedPolicy}</span>
                            ) : (
                              <span className={s.sectionSub}>—</span>
                            )}
                          </td>
                          <td>
                            <div className={s.tableActions}>
                              <Link
                                href={traceHref(item.domain)}
                                prefetch={false}
                                className={`u5-btn u5-btn-secondary ${s.compactAction}`}
                              >
                                链路分析 <ExternalLink size={12} aria-hidden="true" />
                              </Link>
                              <button
                                type="button"
                                className={`u5-btn u5-btn-danger ${s.compactAction}`}
                                disabled={isBusy}
                                onClick={() => triggerRemoveDomain(item)}
                              >
                                <Trash2 size={12} aria-hidden="true" /> 移除
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* 2. 上游与缓存配置 */}
          <div
            role="tabpanel"
            aria-labelledby={`${idPrefix}-cd-upstreams`}
            hidden={tab !== 'upstreams'}
            className={s.panel}
          >
            {draft && (
              <form className={`u5-panel ${s.sectionPanel}`} onSubmit={handleSaveConfig} aria-label="ChinaDNS-NG 上游与缓存配置">
                <div className={s.sectionHead}>
                  <div className={s.sectionHeadText}>
                    <h3 className="u5-sec-title">上游 DNS 与缓存参数</h3>
                    <span className={s.sectionSub}>保存后立即重启 ChinaDNS-NG，若启动异常路由器自动回滚旧配置</span>
                  </div>
                </div>

                <div className={s.grid2}>
                  <div className={s.field}>
                    <label htmlFor={`${idPrefix}-cd-china`}>国内 DNS 上游（1–4 个，IPv4 或 IPv4#端口，每行或逗号分隔）</label>
                    <textarea
                      id={`${idPrefix}-cd-china`}
                      rows={3}
                      className={`u5-textarea ${s.mono}`}
                      autoCapitalize="none"
                      spellCheck={false}
                      disabled={isBusy}
                      value={draft.chinaDns}
                      onChange={(event) => {
                        setDraft({ ...draft, chinaDns: event.target.value });
                        setConfigFormError('');
                      }}
                    />
                  </div>
                  <div className={s.field}>
                    <label htmlFor={`${idPrefix}-cd-trust`}>代理域名上游（Mihomo DNS，1–4 个，IPv4 或 IPv4#端口）</label>
                    <textarea
                      id={`${idPrefix}-cd-trust`}
                      rows={3}
                      className={`u5-textarea ${s.mono}`}
                      autoCapitalize="none"
                      spellCheck={false}
                      disabled={isBusy}
                      value={draft.trustDns}
                      onChange={(event) => {
                        setDraft({ ...draft, trustDns: event.target.value });
                        setConfigFormError('');
                      }}
                    />
                  </div>
                </div>

                <div className={s.grid3}>
                  <div className={s.field}>
                    <label htmlFor={`${idPrefix}-cd-timeout`}>查询超时（秒，1–10）</label>
                    <input
                      id={`${idPrefix}-cd-timeout`}
                      className={`u5-input ${s.mono}`}
                      inputMode="numeric"
                      disabled={isBusy}
                      value={draft.timeoutSec}
                      onChange={(event) => {
                        setDraft({ ...draft, timeoutSec: event.target.value });
                        setConfigFormError('');
                      }}
                    />
                  </div>
                  <div className={s.field}>
                    <label htmlFor={`${idPrefix}-cd-cache`}>缓存条数（0–65536，0 为关闭）</label>
                    <input
                      id={`${idPrefix}-cd-cache`}
                      className={`u5-input ${s.mono}`}
                      inputMode="numeric"
                      disabled={isBusy}
                      value={draft.cache}
                      onChange={(event) => {
                        setDraft({ ...draft, cache: event.target.value });
                        setConfigFormError('');
                      }}
                    />
                  </div>
                  <div className={s.field}>
                    <label htmlFor={`${idPrefix}-cd-stale`}>乐观缓存过期（秒，0–604800）</label>
                    <input
                      id={`${idPrefix}-cd-stale`}
                      className={`u5-input ${s.mono}`}
                      inputMode="numeric"
                      disabled={isBusy}
                      value={draft.cacheStale}
                      onChange={(event) => {
                        setDraft({ ...draft, cacheStale: event.target.value });
                        setConfigFormError('');
                      }}
                    />
                  </div>
                </div>

                {configFormError && <div className="u5-alert u5-alert-bad" role="alert"><span>{configFormError}</span></div>}

                <div className={s.buttonRow}>
                  <button
                    type="button"
                    className="u5-btn u5-btn-ghost"
                    disabled={isBusy}
                    onClick={() => {
                      setDraft(chinaDnsDraftFrom(overview.status));
                      setConfigFormError('');
                    }}
                  >
                    重置修改
                  </button>
                  <button type="submit" className="u5-btn u5-btn-primary" disabled={isBusy}>
                    {busyAction === 'save-config' ? '保存并重启中…' : '保存配置并重启'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * AdGuard Home 与 ChinaDNS-NG 统一视图（运行状态、统计与配置合二为一）。
 */
export default function DnsSettings({ section, adguardData, canTrace, onRefresh }: DnsSettingsProps) {
  if (section === 'chinadns') {
    return <ChinaDnsSettingsSection />;
  }
  return <AdGuardSettingsSection adguardData={adguardData} canTrace={canTrace} onRefresh={onRefresh} />;
}
