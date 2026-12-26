'use client';

import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  FileCode2,
  Gauge,
  Layers,
  ListFilter,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Route,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  Undo2,
  Zap,
} from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import s from '@/app/netdash/v2/clash.module.css';

import type { FormEvent, KeyboardEvent } from 'react';
import type {
  ClashConfigValidationResult,
  ClashGroupDelayResult,
  ClashLogLevel,
  ClashMode,
  ClashOverviewSnapshot,
  ClashProxyDelayResult,
  ClashProxyGroup,
  ClashReloadStrategy,
  ClashRulesResponse,
  NikkiRuleType,
  NikkiSubscriptionItem,
  NikkiSubscriptionPrefer,
} from '@/app/types/netdash-clash.type';

type TabKey = 'groups' | 'subscriptions' | 'rules' | 'runtime';
type RuleSubTab = 'live' | 'providers' | 'uci';
type NodeFilter = 'all' | 'alive' | 'tested';
type NodeSort = 'default' | 'delay' | 'name';

interface TabSpec {
  id: TabKey;
  label: string;
}

const TABS: readonly TabSpec[] = [
  { id: 'groups', label: '策略组与节点' },
  { id: 'subscriptions', label: '订阅与配置' },
  { id: 'rules', label: '分流规则' },
  { id: 'runtime', label: '运行配置与测速' },
];

const MODE_OPTIONS: ReadonlyArray<{ id: ClashMode; label: string; desc: string }> = [
  { id: 'rule', label: '规则分流', desc: '按分流规则与规则集匹配路由' },
  { id: 'global', label: '全局代理', desc: '所有流量统一走 GLOBAL 策略组' },
  { id: 'direct', label: '全部直连', desc: '跳过代理节点直接出站访问' },
];

const MODE_LABELS: Record<ClashMode, string> = {
  rule: '规则分流 (Rule)',
  global: '全局代理 (Global)',
  direct: '全部直连 (Direct)',
};

const LOG_LEVELS: readonly ClashLogLevel[] = ['silent', 'error', 'warning', 'info', 'debug'];

const TEST_URL_PRESETS: ReadonlyArray<{ label: string; url: string }> = [
  { label: 'gstatic 204（推荐）', url: 'https://www.gstatic.com/generate_204' },
  { label: 'Cloudflare 204', url: 'https://cp.cloudflare.com/generate_204' },
  { label: 'Google 204', url: 'https://www.google.com/generate_204' },
  { label: '自定义地址', url: '__custom__' },
];

const NIKKI_RULE_TYPE_OPTIONS: readonly NikkiRuleType[] = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'DOMAIN-WILDCARD',
  'DOMAIN-REGEX',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'DST-PORT',
  'GEOSITE',
  'GEOIP',
  'RULE-SET',
  'PROCESS-NAME',
  'MATCH',
];

const GROUP_TYPE_LABELS: Record<string, string> = {
  Selector: '手动选择',
  URLTest: '自动测速',
  Fallback: '故障转移',
  LoadBalance: '负载均衡',
  Relay: '链式代理',
  Smart: '智能择优',
};

interface ConfirmRequest {
  title: string;
  description: string;
  details: string[];
  confirmText: string;
  danger?: boolean;
  /** 仅用于触发更新订阅等可附带勾选选项的操作。 */
  checkboxLabel?: string;
  checkboxDefault?: boolean;
  onConfirm: (checked: boolean) => Promise<void>;
}

interface SubscriptionDraft {
  sectionId?: string;
  name: string;
  url: string;
  infoUrl: string;
  userAgent: string;
  prefer: NikkiSubscriptionPrefer;
}

interface CustomRuleDraft {
  type: NikkiRuleType;
  matcher: string;
  node: string;
  noResolve: boolean;
  enabled: boolean;
  reloadAfter: boolean;
}

interface LastSwitchUndo {
  group: string;
  previous: string;
  current: string;
}

interface ApiEnvelope<T> {
  success?: boolean;
  data?: T & { message?: string };
}

function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let n = value / 1024;
  let idx = 0;
  while (n >= 1024 && idx < units.length - 1) {
    n /= 1024;
    idx += 1;
  }
  return `${n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2)} ${units[idx]}`;
}

function formatDateTime(ts: number | string | null | undefined): string {
  if (ts === null || ts === undefined || ts === '') return '—';
  const parsed = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(parsed) || parsed <= 0) return String(ts);
  return new Date(parsed).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatExpire(ts: number | null, fallbackText: string | null): { text: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' } {
  if (ts !== null && ts > 0) {
    const daysLeft = Math.ceil((ts - Date.now()) / (24 * 3600 * 1000));
    const dateStr = new Date(ts).toLocaleDateString('zh-CN');
    if (daysLeft < 0) return { text: `已过期 (${dateStr})`, tone: 'danger' };
    if (daysLeft <= 7) return { text: `${dateStr}（剩 ${daysLeft} 天）`, tone: 'warn' };
    return { text: `${dateStr}（剩 ${daysLeft} 天）`, tone: 'ok' };
  }
  if (fallbackText) return { text: fallbackText, tone: 'neutral' };
  return { text: '未标注', tone: 'neutral' };
}

function delayToneClass(delay: number | null | undefined): string {
  if (delay === null || delay === undefined || delay <= 0) return s.delayMute;
  if (delay < 120) return s.delayGood;
  if (delay < 300) return s.delayMid;
  return s.delayBad;
}

function delayText(delay: number | null | undefined, alive?: boolean | null): string {
  if (delay !== null && delay !== undefined && delay > 0) return `${delay} ms`;
  if (alive === false) return '不可达';
  return '未测速';
}

function isValidHttpUrlClient(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

async function fetchOverview(signal?: AbortSignal): Promise<ClashOverviewSnapshot> {
  const response = await fetch('/api/netdash/clash', { cache: 'no-store', signal });
  if (response.status === 401 || response.status === 403) {
    window.location.replace(response.status === 401 ? '/login' : '/homepage');
    throw new Error('会话未授权');
  }
  const body = (await response.json().catch(() => null)) as ApiEnvelope<ClashOverviewSnapshot> | null;
  if (!response.ok || !body?.success || !body.data) {
    throw new Error(body?.data?.message || '读取 Clash / Nikki 状态失败');
  }
  return body.data;
}

async function postClashAction<T = Record<string, unknown>>(
  payload: Record<string, unknown>,
): Promise<{ message: string; result: T }> {
  const response = await fetch('/api/netdash/clash', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (response.status === 401) {
    window.location.replace('/login');
    throw new Error('请重新登录');
  }
  const body = (await response.json().catch(() => null)) as ApiEnvelope<{ message?: string; result?: T }> | null;
  if (!response.ok || !body?.success || !body.data) {
    throw new Error(body?.data?.message || '操作执行失败');
  }
  return {
    message: body.data.message || '操作已完成',
    result: body.data.result as T,
  };
}

async function fetchRulesPage(
  params: { query: string; type: string; proxy: string; offset: number; limit: number; refresh?: boolean },
  signal?: AbortSignal,
): Promise<ClashRulesResponse> {
  const qs = new URLSearchParams({
    offset: String(params.offset),
    limit: String(params.limit),
  });
  if (params.query.trim()) qs.set('query', params.query.trim());
  if (params.type) qs.set('type', params.type);
  if (params.proxy) qs.set('proxy', params.proxy);
  if (params.refresh) qs.set('refresh', '1');
  const response = await fetch(`/api/netdash/clash/rules?${qs.toString()}`, { cache: 'no-store', signal });
  const body = (await response.json().catch(() => null)) as ApiEnvelope<ClashRulesResponse> | null;
  if (!response.ok || !body?.success || !body.data) {
    throw new Error(body?.data?.message || '读取分流规则失败');
  }
  return body.data;
}

/**
 * Nikki / Mihomo / Clash 管控页面（/admin/netdash/v2/clash）。
 */
export default function ClashManagement() {
  const idPrefix = useId();

  // 核心快照状态
  const [overview, setOverview] = useState<ClashOverviewSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');

  // 标签与交互状态
  const params = useSearchParams();
  const [activeTab, setActiveTab] = useState<TabKey>(() => TABS.find(tab => tab.id === params.get('tab'))?.id ?? 'groups');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [lastUndo, setLastUndo] = useState<LastSwitchUndo | null>(null);
  const [validation, setValidation] = useState<ClashConfigValidationResult | null>(null);

  // 运行模式与日志级别控制
  const [persistModeUci, setPersistModeUci] = useState(true);
  const [selectedLogLevel, setSelectedLogLevel] = useState<ClashLogLevel>('warning');

  // 策略组与节点状态
  const [selectedGroupName, setSelectedGroupName] = useState('');
  const [groupQuery, setGroupQuery] = useState('');
  const [showHiddenGroups, setShowHiddenGroups] = useState(false);
  const [nodeQuery, setNodeQuery] = useState('');
  const [nodeFilter, setNodeFilter] = useState<NodeFilter>('all');
  const [nodeSort, setNodeSort] = useState<NodeSort>('default');
  const [liveDelays, setLiveDelays] = useState<Record<string, number | null>>({});
  const [testingNodes, setTestingNodes] = useState<Record<string, boolean>>({});
  const [groupBenchResult, setGroupBenchResult] = useState<ClashGroupDelayResult | null>(null);

  // 代理测速全局参数
  const [testUrlPreset, setTestUrlPreset] = useState(TEST_URL_PRESETS[0].url);
  const [customTestUrl, setCustomTestUrl] = useState('');
  const [testTimeoutMs, setTestTimeoutMs] = useState(5000);
  const [benchGroupName, setBenchGroupName] = useState('');

  // 分流规则状态
  const [ruleSubTab, setRuleSubTab] = useState<RuleSubTab>('live');
  const [rulesData, setRulesData] = useState<ClashRulesResponse | null>(null);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesError, setRulesError] = useState('');
  const [ruleQueryInput, setRuleQueryInput] = useState('');
  const [ruleQueryApplied, setRuleQueryApplied] = useState('');
  const [ruleTypeFilter, setRuleTypeFilter] = useState('');
  const [ruleProxyFilter, setRuleProxyFilter] = useState('');
  const [ruleOffset, setRuleOffset] = useState(0);
  const [rulesRevision, setRulesRevision] = useState(0);

  // 原生 <dialog> 弹窗状态
  const confirmDialogRef = useRef<HTMLDialogElement>(null);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);

  const subDialogRef = useRef<HTMLDialogElement>(null);
  const [subDraft, setSubDraft] = useState<SubscriptionDraft | null>(null);
  const [subFormError, setSubFormError] = useState('');

  const ruleDialogRef = useRef<HTMLDialogElement>(null);
  const [ruleDraft, setRuleDraft] = useState<CustomRuleDraft | null>(null);
  const [ruleFormError, setRuleFormError] = useState('');

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const overviewAbortRef = useRef<AbortController | null>(null);

  const effectiveTestUrl = testUrlPreset === '__custom__' ? customTestUrl.trim() : testUrlPreset;

  const loadOverview = useCallback(async (isInitial = false) => {
    overviewAbortRef.current?.abort();
    const controller = new AbortController();
    overviewAbortRef.current = controller;
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const data = await fetchOverview(AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]));
      if (controller.signal.aborted) return;
      setOverview(data);
      setLoadError('');
      if (data.runtime.logLevel) setSelectedLogLevel(data.runtime.logLevel);
      setSelectedGroupName((prev) => {
        if (prev && data.groups.some((g) => g.name === prev)) return prev;
        return data.groups.find((g) => !g.hidden)?.name ?? data.groups[0]?.name ?? '';
      });
      setBenchGroupName((prev) => {
        if (prev && data.groups.some((g) => g.name === prev)) return prev;
        return data.groups.find((g) => !g.hidden)?.name ?? data.groups[0]?.name ?? '';
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setLoadError(error instanceof Error && error.name === 'TimeoutError'
        ? '连接超时，请检查 OpenWrt 与 Mihomo 的运行状态。'
        : error instanceof Error ? error.message : '读取 Nikki / Mihomo 状态失败');
    } finally {
      if (overviewAbortRef.current === controller) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadOverview(true), 0);
    return () => {
      window.clearTimeout(timer);
      overviewAbortRef.current?.abort();
    };
  }, [loadOverview]);

  // 进入分流规则标签时按需拉取分页规则
  useEffect(() => {
    if (activeTab !== 'rules') return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setRulesLoading(true);
      setRulesError('');
      void fetchRulesPage(
        {
          query: ruleQueryApplied,
          type: ruleTypeFilter,
          proxy: ruleProxyFilter,
          offset: ruleOffset,
          limit: 100,
          refresh: rulesRevision > 0,
        },
        controller.signal,
      )
        .then((res) => {
          if (!controller.signal.aborted) setRulesData(res);
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            setRulesError(error instanceof Error ? error.message : '读取分流规则失败');
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setRulesLoading(false);
        });
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [activeTab, ruleQueryApplied, ruleTypeFilter, ruleProxyFilter, ruleOffset, rulesRevision]);

  // 同步原生 <dialog> 的打开/关闭（不使用 open 属性，始终走 showModal()）
  useEffect(() => {
    const dialog = confirmDialogRef.current;
    if (!dialog) return;
    if (confirmReq && !dialog.open) dialog.showModal();
    if (!confirmReq && dialog.open) dialog.close();
  }, [confirmReq]);

  useEffect(() => {
    const dialog = subDialogRef.current;
    if (!dialog) return;
    if (subDraft && !dialog.open) dialog.showModal();
    if (!subDraft && dialog.open) dialog.close();
  }, [subDraft]);

  useEffect(() => {
    const dialog = ruleDialogRef.current;
    if (!dialog) return;
    if (ruleDraft && !dialog.open) dialog.showModal();
    if (!ruleDraft && dialog.open) dialog.close();
  }, [ruleDraft]);

  const openConfirm = useCallback((req: ConfirmRequest) => {
    setConfirmChecked(Boolean(req.checkboxDefault));
    setConfirmReq(req);
  }, []);

  const executeConfirm = async () => {
    if (!confirmReq || busyAction) return;
    const target = confirmReq;
    const checked = confirmChecked;
    confirmDialogRef.current?.close('confirm');
    setConfirmReq(null);
    setActionError('');
    setStatusNotice('');
    try {
      await target.onConfirm(checked);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '操作执行失败');
    }
  };

  const canWrite = Boolean(overview?.canWrite);

  const nodeMap = useMemo(() => {
    const map = new Map<string, ClashOverviewSnapshot['nodes'][number]>();
    for (const node of overview?.nodes ?? []) map.set(node.name, node);
    return map;
  }, [overview]);

  const visibleGroups = useMemo(() => {
    const list = overview?.groups ?? [];
    const q = groupQuery.trim().toLowerCase();
    return list.filter((group) => {
      if (!showHiddenGroups && group.hidden) return false;
      if (!q) return true;
      return (
        group.name.toLowerCase().includes(q)
        || group.now.toLowerCase().includes(q)
        || (group.resolvedNode ?? '').toLowerCase().includes(q)
      );
    });
  }, [overview, groupQuery, showHiddenGroups]);

  const activeGroup: ClashProxyGroup | null = useMemo(() => {
    const list = overview?.groups ?? [];
    return list.find((g) => g.name === selectedGroupName) ?? visibleGroups[0] ?? list[0] ?? null;
  }, [overview, selectedGroupName, visibleGroups]);

  const getNodeDelay = useCallback((name: string): number | null => {
    if (Object.hasOwn(liveDelays, name)) return liveDelays[name] ?? null;
    return nodeMap.get(name)?.delay ?? null;
  }, [liveDelays, nodeMap]);

  const activeGroupMembers = useMemo(() => {
    if (!activeGroup) return [];
    const q = nodeQuery.trim().toLowerCase();
    const mapped = activeGroup.all.map((memberName, originalIndex) => {
      const info = nodeMap.get(memberName);
      const delay = getNodeDelay(memberName);
      const alive = Object.hasOwn(liveDelays, memberName)
        ? (liveDelays[memberName] !== null && (liveDelays[memberName] ?? 0) > 0)
        : info?.alive ?? null;
      return {
        name: memberName,
        originalIndex,
        type: info?.type ?? 'Unknown',
        udp: info?.udp ?? null,
        isGroup: info?.isGroup ?? false,
        alive,
        delay,
      };
    });

    const filtered = mapped.filter((item) => {
      if (q && !item.name.toLowerCase().includes(q) && !item.type.toLowerCase().includes(q)) {
        return false;
      }
      if (nodeFilter === 'alive') {
        return item.alive === true || (item.delay !== null && item.delay > 0);
      }
      if (nodeFilter === 'tested') {
        return item.delay !== null && item.delay > 0;
      }
      return true;
    });

    if (nodeSort === 'delay') {
      filtered.sort((a, b) => {
        const da = a.delay && a.delay > 0 ? a.delay : Number.POSITIVE_INFINITY;
        const db = b.delay && b.delay > 0 ? b.delay : Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
        return a.originalIndex - b.originalIndex;
      });
    } else if (nodeSort === 'name') {
      filtered.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    }

    return filtered;
  }, [activeGroup, nodeMap, nodeQuery, nodeFilter, nodeSort, getNodeDelay, liveDelays]);

  const fastestInActiveGroup = useMemo(() => {
    if (!activeGroup) return null;
    let best: { name: string; delay: number } | null = null;
    for (const member of activeGroup.all) {
      const d = getNodeDelay(member);
      if (d !== null && d > 0 && (!best || d < best.delay)) {
        best = { name: member, delay: d };
      }
    }
    return best;
  }, [activeGroup, getNodeDelay]);

  const kpiStats = useMemo(() => {
    const groups = overview?.groups ?? [];
    const leafNodes = (overview?.nodes ?? []).filter((n) => !n.isGroup);
    const reachableLeaves = leafNodes.filter((n) => {
      const d = getNodeDelay(n.name);
      return (d !== null && d > 0) || n.alive === true;
    });
    return {
      groupCount: groups.length,
      leafCount: leafNodes.length,
      reachableCount: reachableLeaves.length,
      ruleTotal: overview?.rulesSummary.total ?? 0,
      providerRuleTotal: overview?.rulesSummary.providerTotal ?? 0,
    };
  }, [overview, getNodeDelay]);

  const validateTestUrlBeforeRun = (): string | null => {
    if (!effectiveTestUrl) {
      setActionError('请输入测速目标地址');
      return null;
    }
    if (!isValidHttpUrlClient(effectiveTestUrl)) {
      setActionError('测速目标地址必须是有效的 HTTP(S) 链接且不含账号密码');
      return null;
    }
    return effectiveTestUrl;
  };

  // --- 动作处理 ---

  const handleValidateConfig = async () => {
    if (busyAction) return;
    setBusyAction('validate-config');
    setActionError('');
    setStatusNotice('');
    try {
      const { message, result } = await postClashAction<ClashConfigValidationResult>({
        action: 'validate-config',
      });
      setValidation(result);
      setStatusNotice(message);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '配置预检失败');
    } finally {
      setBusyAction(null);
    }
  };

  const requestModeChange = (targetMode: ClashMode) => {
    if (!overview || !canWrite || busyAction || overview.runtime.mode === targetMode) return;
    const currentLabel = overview.runtime.mode ? MODE_LABELS[overview.runtime.mode] : '未知';
    const nextLabel = MODE_LABELS[targetMode];
    openConfirm({
      title: '确认切换运行模式',
      description: targetMode === 'direct'
        ? '切换为「全部直连」后，所有流量都将跳过代理节点直接出站。'
        : targetMode === 'global'
          ? '切换为「全局代理」后，所有流量都将转发至 GLOBAL 策略组，国内网站也可能走代理。'
          : '切换为「规则分流」后，流量将按当前分流规则与规则集自动路由。',
      details: [
        `变更：${currentLabel} → ${nextLabel}`,
        persistModeUci ? '同时持久化到 OpenWrt Nikki UCI（nikki.mixin.mode）' : '仅实时热生效，不改写 UCI 配置',
      ],
      confirmText: `确认切换为${MODE_OPTIONS.find((m) => m.id === targetMode)?.label ?? targetMode}`,
      danger: targetMode !== 'rule',
      onConfirm: async () => {
        setBusyAction(`mode:${targetMode}`);
        try {
          const { message } = await postClashAction({
            action: 'set-mode',
            mode: targetMode,
            persistToUci: persistModeUci,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestReload = (strategy: ClashReloadStrategy) => {
    if (!canWrite || busyAction) return;
    const meta = {
      hot: {
        title: '确认热重载 Mihomo 配置',
        description: '将在重载前自动执行 mihomo -t 语法预检（若路由允许），通过后热加载 /etc/nikki/run/config.yaml，不重建防火墙规则。',
        confirmText: '确认热重载',
        danger: false,
      },
      'nikki-reload': {
        title: '确认重载 Nikki 服务',
        description: '将重新合成当前订阅配置与 UCI Mixin 规则并执行 service nikki reload，代理连接可能短暂重置（数秒内恢复）。',
        confirmText: '确认重载 Nikki',
        danger: false,
      },
      'nikki-restart': {
        title: '确认重启 Nikki 完整服务',
        description: '将完整停止并重启 Nikki 与 Mihomo 进程并重建透明代理表，期间全网代理流量会中断数秒。',
        confirmText: '确认重启服务',
        danger: true,
      },
    }[strategy];

    openConfirm({
      title: meta.title,
      description: meta.description,
      details: [
        `策略：${strategy}`,
        `激活配置：${overview?.nikki.activeProfile || '未配置'}`,
        '完成后将自动轮询核验 Mihomo 控制器恢复就绪。',
      ],
      confirmText: meta.confirmText,
      danger: meta.danger,
      onConfirm: async () => {
        setBusyAction(`reload:${strategy}`);
        try {
          const { message } = await postClashAction({
            action: 'reload-config',
            strategy,
            validateFirst: true,
            confirm: true,
          });
          setStatusNotice(message);
          setLastUndo(null);
          await loadOverview();
          if (activeTab === 'rules') setRulesRevision((v) => v + 1);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestSelectNode = (group: ClashProxyGroup, targetProxy: string) => {
    if (!canWrite || busyAction || !group.selectable || group.now === targetProxy) return;
    const targetDelay = getNodeDelay(targetProxy);
    const isAutoGroup = group.type === 'URLTest' || group.type === 'Fallback';
    openConfirm({
      title: '确认切换策略组节点',
      description: isAutoGroup
        ? `「${group.name}」为自动策略组（${group.type}），手动选择后将固定在该节点，后续可随时恢复自动择优。`
        : `将切换策略组「${group.name}」的出口节点，并回读 Mihomo 确认生效。`,
      details: [
        `策略组：${group.name}（${GROUP_TYPE_LABELS[group.type] ?? group.type}）`,
        `变更：${group.now || '无'} → ${targetProxy}`,
        `目标延迟：${delayText(targetDelay, nodeMap.get(targetProxy)?.alive)}`,
      ],
      confirmText: '确认切换节点',
      onConfirm: async () => {
        setBusyAction(`select:${group.name}`);
        try {
          const { message, result } = await postClashAction<{
            group: string;
            previous: string;
            current: string;
          }>({
            action: 'select-proxy',
            group: group.name,
            proxy: targetProxy,
            confirm: true,
          });
          setStatusNotice(message);
          if (result?.previous && result.previous !== result.current) {
            setLastUndo({ group: result.group, previous: result.previous, current: result.current });
          }
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleUndoLastSwitch = () => {
    if (!lastUndo || !canWrite || busyAction) return;
    const undo = lastUndo;
    openConfirm({
      title: '回退节点切换',
      description: `将策略组「${undo.group}」回退到变更前的节点。`,
      details: [`回退：${undo.current} → ${undo.previous}`],
      confirmText: '确认回退',
      onConfirm: async () => {
        setBusyAction(`select:${undo.group}`);
        try {
          const { message } = await postClashAction({
            action: 'select-proxy',
            group: undo.group,
            proxy: undo.previous,
            confirm: true,
          });
          setStatusNotice(`已回退：${message}`);
          setLastUndo(null);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestUnpinGroup = (group: ClashProxyGroup) => {
    if (!canWrite || busyAction) return;
    openConfirm({
      title: '恢复自动择优',
      description: `解除策略组「${group.name}」当前手动固定的节点「${group.fixed ?? group.now}」，交回 ${group.type} 自动选择。`,
      details: [`策略组：${group.name}`, `当前固定：${group.fixed ?? group.now}`],
      confirmText: '恢复自动',
      onConfirm: async () => {
        setBusyAction(`unpin:${group.name}`);
        try {
          const { message } = await postClashAction({
            action: 'unpin-group',
            group: group.name,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleTestSingleNode = async (nodeName: string) => {
    const url = validateTestUrlBeforeRun();
    if (!url || testingNodes[nodeName]) return;
    setActionError('');
    setTestingNodes((prev) => ({ ...prev, [nodeName]: true }));
    try {
      const { message, result } = await postClashAction<ClashProxyDelayResult>({
        action: 'test-proxy-delay',
        name: nodeName,
        url,
        timeoutMs: testTimeoutMs,
      });
      setLiveDelays((prev) => ({ ...prev, [nodeName]: result.reachable ? result.delay : null }));
      setStatusNotice(message);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `节点 ${nodeName} 测速失败`);
    } finally {
      setTestingNodes((prev) => ({ ...prev, [nodeName]: false }));
    }
  };

  const handleTestGroupDelay = async (groupName: string) => {
    const url = validateTestUrlBeforeRun();
    if (!url || busyAction) return;
    setBusyAction(`delay-group:${groupName}`);
    setActionError('');
    setStatusNotice('');
    try {
      const { message, result } = await postClashAction<ClashGroupDelayResult>({
        action: 'test-group-delay',
        group: groupName,
        url,
        timeoutMs: testTimeoutMs,
      });
      setGroupBenchResult(result);
      const groupObj = overview?.groups.find((g) => g.name === groupName);
      setLiveDelays((prev) => {
        const next = { ...prev };
        for (const member of groupObj?.all ?? []) {
          next[member] = result.delays[member] ?? null;
        }
        return next;
      });
      setStatusNotice(message);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : `策略组 ${groupName} 测速失败`);
    } finally {
      setBusyAction(null);
    }
  };

  const requestUpdateNikkiSubscription = (sub: NikkiSubscriptionItem) => {
    if (!canWrite || busyAction) return;
    openConfirm({
      title: '更新 Nikki 订阅',
      description: `将通过 OpenWrt luci.nikki.update_subscription 拉取订阅「${sub.name}」并校验 YAML 格式。`,
      details: [
        `订阅：${sub.name} (${sub.id})`,
        `脱敏地址：${sub.maskedUrl || '未设置'}`,
        `User-Agent：${sub.userAgent} · 优先：${sub.prefer === 'remote' ? '远端' : '本地'}`,
      ],
      confirmText: '立即更新订阅',
      checkboxLabel: sub.isActive ? '更新成功后自动重载 Nikki 使新节点立即生效' : undefined,
      checkboxDefault: sub.isActive,
      onConfirm: async (reloadAfter) => {
        setBusyAction(`sub-update:${sub.id}`);
        try {
          const { message } = await postClashAction({
            action: 'update-subscription',
            sectionId: sub.id,
            reloadAfter: sub.isActive ? reloadAfter : false,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestSwitchProfile = (profileId: string, label: string) => {
    if (!canWrite || busyAction || overview?.nikki.activeProfile === profileId) return;
    openConfirm({
      title: '切换生效配置 / 订阅',
      description: '将更新 nikki.config.profile 并重载 Nikki。若重载后 Mihomo 未能在 18 秒内恢复正常，后端将自动回滚到当前生效配置。',
      details: [
        `当前生效：${overview?.nikki.activeProfile || '未配置'}`,
        `切换目标：${label} (${profileId})`,
        '保护机制：自动校验核心就绪，失败自动回滚。',
      ],
      confirmText: '确认切换并重载',
      danger: true,
      onConfirm: async () => {
        setBusyAction(`profile:${profileId}`);
        try {
          const { message } = await postClashAction({
            action: 'switch-profile',
            profile: profileId,
            confirm: true,
          });
          setStatusNotice(message);
          setLastUndo(null);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestDeleteSubscription = (sub: NikkiSubscriptionItem) => {
    if (!canWrite || busyAction || sub.isActive) return;
    openConfirm({
      title: '删除 Nikki 订阅',
      description: `确认从 OpenWrt UCI 删除订阅「${sub.name}」？此操作不可撤销。`,
      details: [`订阅 ID：${sub.id}`, `地址：${sub.maskedUrl || '未设置'}`],
      confirmText: '确认删除',
      danger: true,
      onConfirm: async () => {
        setBusyAction(`sub-del:${sub.id}`);
        try {
          const { message } = await postClashAction({
            action: 'delete-subscription',
            sectionId: sub.id,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleSaveSubscription = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!subDraft || busyAction) return;
    const name = subDraft.name.trim();
    const url = subDraft.url.trim();
    const infoUrl = subDraft.infoUrl.trim();
    if (!name || name.length > 64) {
      setSubFormError('请输入 1–64 字符的订阅名称');
      return;
    }
    if (!subDraft.sectionId && !url) {
      setSubFormError('新增订阅必须填写订阅地址');
      return;
    }
    if (url && !isValidHttpUrlClient(url)) {
      setSubFormError('订阅地址必须是有效的 HTTP(S) 链接且不含内嵌账号密码');
      return;
    }
    if (infoUrl && !isValidHttpUrlClient(infoUrl)) {
      setSubFormError('流量信息地址必须是有效的 HTTP(S) 链接');
      return;
    }

    setSubFormError('');
    const draftSnapshot = { ...subDraft, name, url, infoUrl };
    subDialogRef.current?.close('submit');
    setSubDraft(null);
    openConfirm({
      title: draftSnapshot.sectionId ? '确认保存订阅修改' : '确认新增 Nikki 订阅',
      description: draftSnapshot.sectionId
        ? '将更新 OpenWrt UCI 中的订阅配置；若订阅地址留空则保留路由器原有链接。'
        : '将把新订阅写入 OpenWrt /etc/config/nikki，不会自动切换当前生效配置。',
      details: [
        `名称：${draftSnapshot.name}`,
        `订阅地址：${draftSnapshot.url ? '已提供新链接（服务端将校验公网地址）' : '保持原链接不变'}`,
        `User-Agent：${draftSnapshot.userAgent} · 优先源：${draftSnapshot.prefer}`,
      ],
      confirmText: '确认写入 UCI',
      onConfirm: async () => {
        setBusyAction('sub-save');
        try {
          const payload: Record<string, unknown> = {
            action: 'save-subscription',
            name: draftSnapshot.name,
            userAgent: draftSnapshot.userAgent,
            prefer: draftSnapshot.prefer,
            confirm: true,
          };
          if (draftSnapshot.sectionId) payload.sectionId = draftSnapshot.sectionId;
          if (draftSnapshot.url) payload.url = draftSnapshot.url;
          if (draftSnapshot.infoUrl || !draftSnapshot.sectionId) payload.infoUrl = draftSnapshot.infoUrl;
          const { message } = await postClashAction(payload);
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestUpdateProxyProvider = (providerName: string) => {
    if (!canWrite || busyAction) return;
    openConfirm({
      title: '更新代理提供者',
      description: `触发 Mihomo 从远端重新拉取代理提供者「${providerName}」的节点列表。`,
      details: [`提供者：${providerName}`],
      confirmText: '确认更新',
      checkboxLabel: '更新完成后执行节点健康测速',
      checkboxDefault: true,
      onConfirm: async (healthcheck) => {
        setBusyAction(`provider:${providerName}`);
        try {
          const { message } = await postClashAction({
            action: 'update-proxy-provider',
            name: providerName,
            healthcheck,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleHealthcheckProxyProvider = async (providerName: string) => {
    if (busyAction) return;
    setBusyAction(`provider-hc:${providerName}`);
    setActionError('');
    setStatusNotice('');
    try {
      const { message } = await postClashAction({
        action: 'healthcheck-proxy-provider',
        name: providerName,
      });
      setStatusNotice(message);
      await loadOverview();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '提供者健康检查失败');
    } finally {
      setBusyAction(null);
    }
  };

  const requestUpdateRuleProvider = (providerName: string) => {
    if (!canWrite || busyAction) return;
    openConfirm({
      title: '更新规则集提供者',
      description: `触发 Mihomo 重新拉取规则集「${providerName}」并热更新匹配条目。`,
      details: [`规则集：${providerName}`],
      confirmText: '确认更新规则集',
      onConfirm: async () => {
        setBusyAction(`rule-provider:${providerName}`);
        try {
          const { message } = await postClashAction({
            action: 'update-rule-provider',
            name: providerName,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
          setRulesRevision((v) => v + 1);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const handleSaveCustomRule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ruleDraft || busyAction) return;
    const matcher = ruleDraft.type === 'MATCH' ? '' : ruleDraft.matcher.trim();
    if (ruleDraft.type !== 'MATCH' && (!matcher || matcher.includes(','))) {
      setRuleFormError('请填写有效的匹配表达式（不能包含逗号）');
      return;
    }
    if (!ruleDraft.node.trim()) {
      setRuleFormError('请选择目标策略组或动作');
      return;
    }

    setRuleFormError('');
    const draft = { ...ruleDraft, matcher };
    ruleDialogRef.current?.close('submit');
    setRuleDraft(null);
    openConfirm({
      title: '确认新增 Nikki 自定义分流规则',
      description: draft.reloadAfter
        ? '写入 UCI 后将自动重载 Nikki；若重载校验失败将自动回滚该条规则。'
        : '仅写入 UCI 配置，需手动重载 Nikki 后生效。',
      details: [
        `规则：${draft.type}${draft.matcher ? `,${draft.matcher}` : ''},${draft.node}${draft.noResolve ? ',no-resolve' : ''}`,
        `生效方式：${draft.reloadAfter ? '立即重载 Nikki（含自动回滚）' : '稍后手动重载'}`,
      ],
      confirmText: '确认添加规则',
      onConfirm: async () => {
        setBusyAction('uci-rule-add');
        try {
          const { message } = await postClashAction({
            action: 'add-uci-rule',
            type: draft.type,
            matcher: draft.matcher,
            node: draft.node,
            noResolve: draft.noResolve,
            enabled: draft.enabled,
            reloadAfter: draft.reloadAfter,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
          setRulesRevision((v) => v + 1);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestToggleUciRule = (rule: ClashRulesResponse['uciRules'][number]) => {
    if (!canWrite || busyAction || rule.managedByHomeOps) return;
    const nextEnabled = !rule.enabled;
    openConfirm({
      title: nextEnabled ? '启用自定义分流规则' : '停用自定义分流规则',
      description: '变更会写入 Nikki UCI；勾选自动重载时若核心异常将自动回滚。',
      details: [`规则：${rule.type} ${rule.matcher || '(MATCH)'} → ${rule.node}`],
      confirmText: nextEnabled ? '确认启用' : '确认停用',
      checkboxLabel: '保存后立即重载 Nikki 使规则生效',
      checkboxDefault: true,
      onConfirm: async (reloadAfter) => {
        setBusyAction(`uci-rule:${rule.id}`);
        try {
          const { message } = await postClashAction({
            action: 'toggle-uci-rule',
            id: rule.id,
            enabled: nextEnabled,
            reloadAfter,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
          setRulesRevision((v) => v + 1);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestDeleteUciRule = (rule: ClashRulesResponse['uciRules'][number]) => {
    if (!canWrite || busyAction || rule.managedByHomeOps) return;
    openConfirm({
      title: '删除自定义分流规则',
      description: '确认从 Nikki UCI 删除该条自定义规则？若开启立即重载且失败将自动恢复。',
      details: [`规则：${rule.type} ${rule.matcher || '(MATCH)'} → ${rule.node}`],
      confirmText: '确认删除规则',
      danger: true,
      checkboxLabel: '删除后立即重载 Nikki 使变更生效',
      checkboxDefault: true,
      onConfirm: async (reloadAfter) => {
        setBusyAction(`uci-rule-del:${rule.id}`);
        try {
          const { message } = await postClashAction({
            action: 'delete-uci-rule',
            id: rule.id,
            reloadAfter,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
          setRulesRevision((v) => v + 1);
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  const requestLogLevelChange = () => {
    if (!canWrite || busyAction || !overview) return;
    openConfirm({
      title: '确认调整日志级别',
      description: '将通过 Mihomo PATCH /configs 即时更新日志级别。',
      details: [
        `日志级别：${overview.runtime.logLevel ?? '未知'} → ${selectedLogLevel}`,
        persistModeUci ? '同时持久化到 nikki.mixin.log_level' : '仅当前运行生效',
      ],
      confirmText: '确认修改',
      onConfirm: async () => {
        setBusyAction('log-level');
        try {
          const { message } = await postClashAction({
            action: 'set-log-level',
            logLevel: selectedLogLevel,
            persistToUci: persistModeUci,
            confirm: true,
          });
          setStatusNotice(message);
          await loadOverview();
        } finally {
          setBusyAction(null);
        }
      },
    });
  };

  // 标签栏键盘导航（ArrowLeft / ArrowRight / Home / End）
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const targetTab = TABS[nextIndex];
    setActiveTab(targetTab.id);
    const btn = tabRefs.current[nextIndex];
    btn?.focus();
    btn?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const ruleTargetOptions = useMemo(() => {
    const builtins = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'GLOBAL'];
    const groupNames = (overview?.groups ?? []).map((g) => g.name).filter((n) => !builtins.includes(n));
    return [...groupNames, ...builtins];
  }, [overview]);

  const rankedBenchRows = useMemo(() => {
    const groupObj = overview?.groups.find((g) => g.name === benchGroupName);
    if (!groupObj) return [];
    return groupObj.all
      .map((name) => {
        const info = nodeMap.get(name);
        const delay = groupBenchResult?.group === benchGroupName
          ? (groupBenchResult.delays[name] ?? null)
          : getNodeDelay(name);
        return {
          name,
          type: info?.type ?? 'Unknown',
          delay,
          isCurrent: groupObj.now === name,
        };
      })
      .sort((a, b) => {
        const da = a.delay && a.delay > 0 ? a.delay : Number.POSITIVE_INFINITY;
        const db = b.delay && b.delay > 0 ? b.delay : Number.POSITIVE_INFINITY;
        return da - db || a.name.localeCompare(b.name, 'zh-CN');
      });
  }, [overview, benchGroupName, nodeMap, groupBenchResult, getNodeDelay]);

  if (loading && !overview) {
    return (
      <div className={s.root}>
        <ConsoleLoading variant="overview" label="正在连接 Nikki 与 Mihomo" />
      </div>
    );
  }

  if (!overview && loadError) {
    return (
      <div className={s.root}>
        <div className="u5-alert u5-alert-bad" role="alert">
          <span className={s.bannerText}>
            <AlertTriangle size={15} aria-hidden="true" />
            {loadError}
          </span>
          <button type="button" className="u5-btn u5-btn-secondary" onClick={() => void loadOverview(true)}>
            <RefreshCw size={14} aria-hidden="true" />
            重新连接
          </button>
        </div>
      </div>
    );
  }

  if (!overview) return null;

  const activeProfileLabel = (() => {
    const raw = overview.nikki.activeProfile;
    if (!raw) return '未设置';
    if (raw.startsWith('subscription:')) {
      const id = raw.slice('subscription:'.length);
      const sub = overview.subscriptions.find((item) => item.id === id);
      return sub ? `订阅：${sub.name}` : raw;
    }
    if (raw.startsWith('file:')) return `文件：${raw.slice('file:'.length)}`;
    return raw;
  })();

  const modeDrifted = Boolean(
    overview.runtime.mode && overview.nikki.uciMode && overview.runtime.mode !== overview.nikki.uciMode,
  );

  const totalRulePages = rulesData ? Math.max(1, Math.ceil(rulesData.filtered / rulesData.limit)) : 1;
  const currentRulePage = rulesData ? Math.floor(rulesData.offset / rulesData.limit) + 1 : 1;

  return (
    <div className={s.root}>
      {/* 顶部紧凑运行摘要与操作栏 */}
      <section className={s.summaryBar} aria-label="运行状态与快捷操作">
        <div className={s.summaryRow}>
          <div className={s.summaryLeft}>
            <span className={`${s.badge} ${overview.controllerReachable ? s.badgeOk : s.badgeDanger}`}>
              <span className={s.statusDot} aria-hidden="true" />
              {overview.controllerReachable ? 'Mihomo 在线' : 'Mihomo 离线'}
            </span>
            {overview.mihomoVersion && (
              <span className={s.badge}>Core {overview.mihomoVersion}</span>
            )}
            {overview.nikki.appVersion && (
              <span className={s.badge}>Nikki {overview.nikki.appVersion}</span>
            )}
            <span className={`${s.badge} ${canWrite ? s.badgeAccent : ''}`}>
              {canWrite ? '可管控' : '只读'}
            </span>

            <div className="u5-capsule-seg" role="group" aria-label="Mihomo 运行模式">
              {MODE_OPTIONS.map((option) => {
                const active = overview.runtime.mode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={active ? 'on' : ''}
                    aria-pressed={active}
                    title={option.desc}
                    disabled={!canWrite || !overview.controllerReachable || busyAction !== null}
                    onClick={() => requestModeChange(option.id)}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
            {modeDrifted && (
              <span className={`${s.badge} ${s.badgeWarn}`}>
                UCI: {overview.nikki.uciMode}
              </span>
            )}
          </div>

          <div className={s.summaryActions}>
            {activeGroup && overview.controllerReachable && (
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                disabled={busyAction !== null}
                onClick={() => void handleTestGroupDelay(activeGroup.name)}
                title={`对当前策略组「${activeGroup.name}」执行整组测速`}
              >
                <Gauge size={14} aria-hidden="true" />
                {busyAction === `delay-group:${activeGroup.name}` ? '测速中…' : '当前组测速'}
              </button>
            )}
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              disabled={!canWrite || !overview.controllerReachable || busyAction !== null}
              onClick={() => requestReload('hot')}
              title="热重载 /etc/nikki/run/config.yaml，不重建防火墙规则"
            >
              <Zap size={14} aria-hidden="true" />
              {busyAction === 'reload:hot' ? '热重载中…' : '热重载'}
            </button>
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              disabled={!canWrite || busyAction !== null}
              onClick={() => requestReload('nikki-reload')}
              title="重新合成配置并执行 service nikki reload"
            >
              <RotateCcw size={14} aria-hidden="true" />
              {busyAction === 'reload:nikki-reload' ? '重载中…' : '重载配置'}
            </button>
            <Link href="/admin/netdash/v2/trace" prefetch={false} className="u5-btn u5-btn-secondary">
              <Route size={14} aria-hidden="true" />
              链路分析
            </Link>
            <button
              type="button"
              className="u5-btn u5-btn-secondary"
              disabled={refreshing || busyAction !== null}
              onClick={() => {
                void loadOverview();
                if (activeTab === 'rules') setRulesRevision((v) => v + 1);
              }}
            >
              <RefreshCw size={14} className={refreshing ? s.spin : undefined} aria-hidden="true" />
              {refreshing ? '刷新中…' : '刷新'}
            </button>
          </div>
        </div>

        <div className={s.summaryMetaRow}>
          <div className={s.metaCluster}>
            <span>激活配置：{activeProfileLabel}</span>
            <span className={s.metaDot}>·</span>
            <span>采样 {formatDateTime(overview.sampledAt)}</span>
            <span className={s.metaDot}>·</span>
            <span>启动预检：{overview.nikki.testProfile ? '开启' : '关闭'}</span>
            {canWrite && (
              <>
                <span className={s.metaDot}>·</span>
                <label className={s.inlineCheck}>
                  <input
                    type="checkbox"
                    checked={persistModeUci}
                    onChange={(event) => setPersistModeUci(event.target.checked)}
                  />
                  模式持久化到 UCI
                </label>
              </>
            )}
          </div>

          <div className={s.actionRow}>
            <button
              type="button"
              className="u5-btn u5-btn-ghost"
              disabled={busyAction !== null}
              onClick={() => void handleValidateConfig()}
            >
              <CheckCircle2 size={13} aria-hidden="true" />
              {busyAction === 'validate-config' ? '预检中…' : '配置预检 (mihomo -t)'}
            </button>
            <button
              type="button"
              className="u5-btn u5-btn-danger"
              disabled={!canWrite || busyAction !== null}
              onClick={() => requestReload('nikki-restart')}
            >
              <ShieldAlert size={13} aria-hidden="true" />
              {busyAction === 'reload:nikki-restart' ? '重启中…' : '重启服务'}
            </button>
          </div>
        </div>
      </section>

      {/* 告警、操作回执与回退保护条 */}
      {(overview.warnings.length > 0 || actionError || statusNotice || loadError) && (
        <div className={s.bannerStack}>
          {loadError && (
            <div className="u5-alert u5-alert-bad" role="alert">
              <span className={s.bannerText}>
                <AlertTriangle size={14} aria-hidden="true" />
                刷新失败（保留上次快照）：{loadError}
              </span>
            </div>
          )}
          {overview.warnings.map((warning, idx) => (
            <div key={idx} className="u5-alert u5-alert-warn" role="status">
              <span className={s.bannerText}>
                <AlertTriangle size={14} aria-hidden="true" />
                {warning}
              </span>
            </div>
          ))}
          {actionError && (
            <div className="u5-alert u5-alert-bad" role="alert">
              <span className={s.bannerText}>
                <AlertTriangle size={14} aria-hidden="true" />
                {actionError}
              </span>
              <button type="button" className="u5-btn u5-btn-secondary" onClick={() => setActionError('')}>
                关闭
              </button>
            </div>
          )}
          {statusNotice && (
            <div className="u5-alert u5-alert-ok" role="status">
              <span className={s.bannerText}>
                <CheckCircle2 size={14} aria-hidden="true" />
                {statusNotice}
              </span>
              <div className={s.actionRow}>
                {lastUndo && canWrite && (
                  <button
                    type="button"
                    className="u5-btn u5-btn-secondary"
                    disabled={busyAction !== null}
                    onClick={handleUndoLastSwitch}
                  >
                    <Undo2 size={13} aria-hidden="true" />
                    回退至 {lastUndo.previous}
                  </button>
                )}
                <button type="button" className="u5-btn u5-btn-secondary" onClick={() => setStatusNotice('')}>
                  知道了
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 配置预检输出卡片 */}
      {validation && (
        <section className={s.validationBox} aria-label="配置预检结果">
          <div className={s.validationHead}>
            <strong className={s.validationTitle}>
              <span className={`${s.badge} ${validation.valid ? s.badgeOk : s.badgeDanger}`}>
                {validation.checked ? (validation.valid ? '校验通过' : '校验失败') : '已跳过 CLI 预检'}
              </span>
              {validation.summary}
            </strong>
            <button type="button" className="u5-btn u5-btn-secondary" onClick={() => setValidation(null)}>
              收起
            </button>
          </div>
          {validation.details.length > 0 && (
            <ul className={s.validationList}>
              {validation.details.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          )}
        </section>
      )}

      {/* 页内分段胶囊导航 */}
      <div className={s.tabBarWrap}>
        <div className={`u5-capsule-seg ${s.segScroll}`} role="tablist" aria-label="Clash 管控模块">
          {TABS.map((tab, index) => {
            const selected = activeTab === tab.id;
            const count = tab.id === 'groups'
              ? overview.groups.length
              : tab.id === 'subscriptions'
                ? overview.subscriptions.length + overview.proxyProviders.length
                : tab.id === 'rules'
                  ? overview.rulesSummary.total
                  : null;
            return (
              <button
                key={tab.id}
                ref={(el) => { tabRefs.current[index] = el; }}
                id={`${idPrefix}-tab-${tab.id}`}
                type="button"
                role="tab"
                className={selected ? 'on' : ''}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
              >
                {tab.label}
                {count !== null && <span className={s.tabCount}>{count.toLocaleString('zh-CN')}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab 1: 策略组与节点 */}
      {activeTab === 'groups' && (
        <section
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-groups`}
          className={s.tabpanel}
        >
          <div className={s.kpiGrid}>
            <div className={s.kpiCard}>
              <small>策略组</small>
              <strong>{kpiStats.groupCount}</strong>
              <span>当前模式：{overview.runtime.mode ? MODE_LABELS[overview.runtime.mode] : '—'}</span>
            </div>
            <div className={s.kpiCard}>
              <small>代理节点</small>
              <strong>{kpiStats.leafCount}</strong>
              <span>当前可达 / 在线：{kpiStats.reachableCount} 个</span>
            </div>
            <div className={s.kpiCard}>
              <small>生效分流规则</small>
              <strong>{kpiStats.ruleTotal.toLocaleString('zh-CN')}</strong>
              <span>规则集条目：{kpiStats.providerRuleTotal.toLocaleString('zh-CN')}</span>
            </div>
            <div className={s.kpiCard}>
              <small>订阅与代理源</small>
              <strong>{overview.subscriptions.length + overview.proxyProviders.length}</strong>
              <span>UCI 订阅 {overview.subscriptions.length} · 提供者 {overview.proxyProviders.length}</span>
            </div>
          </div>

          {/* 测速目标配置栏 */}
          <div className={s.toolbar}>
            <label className={s.toolbarLabel}>
              <Gauge size={14} aria-hidden="true" />
              测速地址
              <select
                className="u5-select"
                aria-label="测速地址预设"
                value={testUrlPreset}
                onChange={(event) => setTestUrlPreset(event.target.value)}
              >
                {TEST_URL_PRESETS.map((preset) => (
                  <option key={preset.url} value={preset.url}>{preset.label}</option>
                ))}
              </select>
            </label>
            {testUrlPreset === '__custom__' && (
              <input
                type="url"
                className={`u5-input ${s.customUrlInput}`}
                aria-label="自定义测速地址"
                placeholder="https://cp.cloudflare.com/generate_204"
                value={customTestUrl}
                onChange={(event) => setCustomTestUrl(event.target.value)}
              />
            )}
            <label className={s.toolbarLabel}>
              超时
              <select
                className="u5-select"
                aria-label="测速超时"
                value={testTimeoutMs}
                onChange={(event) => setTestTimeoutMs(Number(event.target.value))}
              >
                <option value={3000}>3 秒</option>
                <option value={5000}>5 秒</option>
                <option value={8000}>8 秒</option>
                <option value={12000}>12 秒</option>
              </select>
            </label>
          </div>

          {!overview.controllerReachable ? (
            <div className={s.section}>
              <div className={s.emptyState}>
                Mihomo 控制器当前不可达，无法读取实时策略组与节点。请先检查「订阅与配置」或点击上方「重载配置」。
              </div>
            </div>
          ) : (
            <div className={s.groupsLayout}>
              {/* 左侧策略组列表 */}
              <div className={s.groupRail} aria-label="策略组列表">
                <label className="u5-search">
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索策略组"
                    placeholder="筛选策略组或当前出口…"
                    value={groupQuery}
                    onChange={(event) => setGroupQuery(event.target.value)}
                  />
                </label>
                {overview.groups.some((g) => g.hidden) && (
                  <label className={s.inlineCheck}>
                    <input
                      type="checkbox"
                      checked={showHiddenGroups}
                      onChange={(event) => setShowHiddenGroups(event.target.checked)}
                    />
                    显示隐藏策略组
                  </label>
                )}
                <div className={`u5-pane-scroll ${s.groupList}`}>
                  {visibleGroups.length === 0 && (
                    <div className={s.emptyState}>没有匹配的策略组</div>
                  )}
                  {visibleGroups.map((group) => {
                    const selected = activeGroup?.name === group.name;
                    const leafDelay = group.resolvedNode ? getNodeDelay(group.resolvedNode) : group.resolvedDelay;
                    return (
                      <button
                        key={group.name}
                        type="button"
                        className={`${s.groupCard} ${selected ? s.groupCardActive : ''}`}
                        aria-current={selected ? 'true' : undefined}
                        onClick={() => setSelectedGroupName(group.name)}
                      >
                        <div className={s.groupCardTop}>
                          <strong title={group.name}>{group.name}</strong>
                          <span className={s.badge}>{GROUP_TYPE_LABELS[group.type] ?? group.type}</span>
                        </div>
                        <div className={s.groupCardNow}>
                          <span title={group.now}>
                            {group.now || '未选择'}
                            {group.resolvedNode && group.resolvedNode !== group.now ? ` → ${group.resolvedNode}` : ''}
                          </span>
                          <b className={delayToneClass(leafDelay)}>{delayText(leafDelay)}</b>
                        </div>
                        <div className={s.groupCardNow}>
                          <span>{group.aliveCount} / {group.totalCount} 节点</span>
                          {group.fixed && <span className={`${s.badge} ${s.badgeWarn}`}>已固定</span>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 右侧当前策略组节点选择面板 */}
              <div className={s.groupDetail}>
                {!activeGroup ? (
                  <div className={s.emptyState}>未找到可用策略组</div>
                ) : (
                  <>
                    <div className={s.groupDetailHead}>
                      <div>
                        <h2 className={s.groupDetailTitle}>
                          <Layers size={15} aria-hidden="true" />
                          {activeGroup.name}
                          <span className={s.badge}>{GROUP_TYPE_LABELS[activeGroup.type] ?? activeGroup.type}</span>
                          {activeGroup.fixed && (
                            <span className={`${s.badge} ${s.badgeWarn}`}>手动固定：{activeGroup.fixed}</span>
                          )}
                        </h2>
                        <div className={s.groupMetaLine}>
                          <span>当前选中：<strong>{activeGroup.now || '—'}</strong></span>
                          {activeGroup.resolvedNode && activeGroup.resolvedNode !== activeGroup.now && (
                            <>
                              <ArrowRight size={12} aria-hidden="true" />
                              <span>最终出口：<strong>{activeGroup.resolvedNode}</strong></span>
                            </>
                          )}
                          <span>· 共 {activeGroup.totalCount} 个候选项</span>
                        </div>
                      </div>

                      <div className={s.actionRow}>
                        <button
                          type="button"
                          className="u5-btn u5-btn-secondary"
                          disabled={busyAction !== null}
                          onClick={() => void handleTestGroupDelay(activeGroup.name)}
                        >
                          <Gauge size={14} aria-hidden="true" />
                          {busyAction === `delay-group:${activeGroup.name}` ? '整组测速中…' : '整组测速'}
                        </button>
                        {fastestInActiveGroup && activeGroup.selectable && canWrite && fastestInActiveGroup.name !== activeGroup.now && (
                          <button
                            type="button"
                            className="u5-btn u5-btn-primary"
                            disabled={busyAction !== null}
                            onClick={() => requestSelectNode(activeGroup, fastestInActiveGroup.name)}
                          >
                            <Zap size={14} aria-hidden="true" />
                            切到最快 ({fastestInActiveGroup.delay} ms)
                          </button>
                        )}
                        {activeGroup.fixed && canWrite && (
                          <button
                            type="button"
                            className="u5-btn u5-btn-secondary"
                            disabled={busyAction !== null}
                            onClick={() => requestUnpinGroup(activeGroup)}
                          >
                            <PinOff size={14} aria-hidden="true" />
                            恢复自动
                          </button>
                        )}
                      </div>
                    </div>

                    <div className={s.toolbar}>
                      <label className={`u5-search ${s.searchWrap}`}>
                        <Search size={14} aria-hidden="true" />
                        <input
                          type="search"
                          aria-label="筛选候选节点"
                          placeholder="搜索节点名称或协议…"
                          value={nodeQuery}
                          onChange={(event) => setNodeQuery(event.target.value)}
                        />
                      </label>
                      <select
                        className="u5-select"
                        aria-label="节点筛选"
                        value={nodeFilter}
                        onChange={(event) => setNodeFilter(event.target.value as NodeFilter)}
                      >
                        <option value="all">全部节点 ({activeGroup.all.length})</option>
                        <option value="alive">仅可用 / 在线</option>
                        <option value="tested">仅已有延迟</option>
                      </select>
                      <select
                        className="u5-select"
                        aria-label="节点排序"
                        value={nodeSort}
                        onChange={(event) => setNodeSort(event.target.value as NodeSort)}
                      >
                        <option value="default">按配置顺序</option>
                        <option value="delay">按延迟由低到高</option>
                        <option value="name">按名称排序</option>
                      </select>
                    </div>

                    {activeGroupMembers.length === 0 ? (
                      <div className={s.emptyState}>当前筛选条件下无匹配节点</div>
                    ) : (
                      <div className={s.nodeGrid}>
                        {activeGroupMembers.map((member) => {
                          const isSelected = activeGroup.now === member.name;
                          const isTesting = Boolean(testingNodes[member.name]);
                          const canSwitchHere = canWrite && activeGroup.selectable && !isSelected && busyAction === null;
                          return (
                            <article
                              key={member.name}
                              className={`${s.nodeCard} ${isSelected ? s.nodeCardSelected : ''}`}
                            >
                              <button
                                type="button"
                                className={s.nodeMainBtn}
                                disabled={!canSwitchHere}
                                title={canSwitchHere ? `点击切换到 ${member.name}` : member.name}
                                onClick={() => requestSelectNode(activeGroup, member.name)}
                              >
                                <div className={s.nodeTitle}>
                                  {isSelected && <Check size={13} aria-hidden="true" />}
                                  <span>{member.name}</span>
                                </div>
                                <div className={s.nodeTags}>
                                  <span className={s.badge}>{member.type}</span>
                                  {member.udp === true && <span className={s.badge}>UDP</span>}
                                  {member.isGroup && <span className={s.badge}>策略组</span>}
                                </div>
                              </button>
                              <div className={s.nodeFooter}>
                                <span className={delayToneClass(member.delay)}>
                                  {delayText(member.delay, member.alive)}
                                </span>
                                <button
                                  type="button"
                                  className="u5-btn u5-btn-secondary"
                                  disabled={isTesting}
                                  onClick={() => void handleTestSingleNode(member.name)}
                                >
                                  {isTesting ? '测速中…' : '测速'}
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Tab 2: 订阅与配置 */}
      {activeTab === 'subscriptions' && (
        <section
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-subscriptions`}
          className={s.tabpanel}
        >
          {/* Nikki UCI 订阅 */}
          <div className={s.section}>
            <div className={s.sectionHead}>
              <div>
                <h2 className={s.sectionTitle}>
                  <Server size={15} aria-hidden="true" />
                  Nikki 订阅列表（OpenWrt UCI）
                </h2>
                <small className={s.sectionDesc}>订阅链接已脱敏展示，不会在页面或 API 中暴露原始 Token；支持实时更新、流量到期展示及切换生效（失败自动回滚）。</small>
              </div>
              {canWrite && (
                <button
                  type="button"
                  className="u5-btn u5-btn-primary"
                  disabled={busyAction !== null}
                  onClick={() => {
                    setSubFormError('');
                    setSubDraft({
                      name: '',
                      url: '',
                      infoUrl: '',
                      userAgent: 'clash.meta',
                      prefer: 'remote',
                    });
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  新增订阅
                </button>
              )}
            </div>

            {overview.subscriptions.length === 0 ? (
              <div className={s.emptyState}>OpenWrt Nikki 中暂未配置 UCI 订阅。</div>
            ) : (
              <div className={s.cardGrid}>
                {overview.subscriptions.map((sub) => {
                  const used = sub.traffic.used;
                  const total = sub.traffic.total;
                  const pct = used !== null && total && total > 0 ? Math.min(100, Math.round((used / total) * 100)) : null;
                  const expire = formatExpire(sub.traffic.expire, sub.expireText);
                  return (
                    <article key={sub.id} className={`${s.subCard} ${sub.isActive ? s.subCardActive : ''}`}>
                      <div className={s.subCardHead}>
                        <div>
                          <strong>{sub.name}</strong>
                          <div className={s.mono}>{sub.maskedUrl || '未填写订阅链接'}</div>
                        </div>
                        {sub.isActive && <span className={`${s.badge} ${s.badgeOk}`}>生效中</span>}
                      </div>

                      {pct !== null && (
                        <div>
                          <div className={s.progressTrack} aria-label={`流量使用率 ${pct}%`}>
                            <div
                              className={`${s.progressBar} ${pct >= 90 ? s.progressBarDanger : pct >= 75 ? s.progressBarWarn : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className={s.metaRow} style={{ marginTop: 4 }}>
                            <span>已用 {sub.usedText || formatBytes(used)} / {sub.totalText || formatBytes(total)}</span>
                            <span>{pct}%</span>
                          </div>
                        </div>
                      )}

                      <div className={s.metaRow}>
                        <span>UA: {sub.userAgent} · 优先: {sub.prefer === 'remote' ? '远端' : '本地'}</span>
                        <span className={
                          expire.tone === 'danger' ? s.delayBad
                            : expire.tone === 'warn' ? s.delayMid
                              : expire.tone === 'ok' ? s.delayGood : undefined
                        }>
                          到期：{expire.text}
                        </span>
                      </div>
                      <div className={s.metaRow}>
                        <span>上次更新：{sub.updatedText ? formatDateTime(sub.updatedText) : '—'}</span>
                        <span>ID: {sub.id}</span>
                      </div>

                      {canWrite && (
                        <div className={s.cardActions}>
                          <button
                            type="button"
                            className="u5-btn u5-btn-secondary"
                            disabled={busyAction !== null}
                            onClick={() => requestUpdateNikkiSubscription(sub)}
                          >
                            <RefreshCw size={13} aria-hidden="true" />
                            {busyAction === `sub-update:${sub.id}` ? '更新中…' : '更新订阅'}
                          </button>
                          {!sub.isActive && (
                            <button
                              type="button"
                              className="u5-btn u5-btn-primary"
                              disabled={busyAction !== null}
                              onClick={() => requestSwitchProfile(`subscription:${sub.id}`, sub.name)}
                            >
                              设为生效
                            </button>
                          )}
                          <button
                            type="button"
                            className="u5-btn u5-btn-secondary"
                            disabled={busyAction !== null}
                            onClick={() => {
                              setSubFormError('');
                              setSubDraft({
                                sectionId: sub.id,
                                name: sub.name,
                                url: '',
                                infoUrl: '',
                                userAgent: sub.userAgent,
                                prefer: sub.prefer,
                              });
                            }}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="u5-btn u5-btn-danger"
                            disabled={busyAction !== null || sub.isActive}
                            title={sub.isActive ? '当前生效订阅不可直接删除' : '删除订阅'}
                            onClick={() => requestDeleteSubscription(sub)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                            删除
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>

          {/* 本地 YAML 配置文件 */}
          <div className={s.section}>
            <div className={s.sectionHead}>
              <div>
                <h2 className={s.sectionTitle}>
                  <FileCode2 size={15} aria-hidden="true" />
                  本地配置文件（/etc/nikki/profiles）
                </h2>
                <small className={s.sectionDesc}>切换本地配置文件时将校验 Mihomo 核心恢复状态，异常自动回滚。</small>
              </div>
            </div>
            {overview.profileFiles.length === 0 ? (
              <div className={s.emptyState}>未检测到本地 YAML 配置文件（或路由器未开放目录读取权限）。</div>
            ) : (
              <div className={s.cardGrid}>
                {overview.profileFiles.map((file) => (
                  <article key={file.id} className={`${s.subCard} ${file.isActive ? s.subCardActive : ''}`}>
                    <div className={s.subCardHead}>
                      <strong>{file.name}</strong>
                      {file.isActive && <span className={`${s.badge} ${s.badgeOk}`}>生效中</span>}
                    </div>
                    <div className={s.metaRow}>
                      <span>大小：{formatBytes(file.size)}</span>
                      <span>修改时间：{formatDateTime(file.mtime)}</span>
                    </div>
                    {canWrite && !file.isActive && (
                      <div className={s.cardActions}>
                        <button
                          type="button"
                          className="u5-btn u5-btn-primary"
                          disabled={busyAction !== null}
                          onClick={() => requestSwitchProfile(file.id, file.name)}
                        >
                          设为生效
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>

          {/* Mihomo 代理提供者 (Proxy Providers) */}
          <div className={s.section}>
            <div className={s.sectionHead}>
              <div>
                <h2 className={s.sectionTitle}>
                  <Layers size={15} aria-hidden="true" />
                  Mihomo 代理提供者（Proxy Providers）
                </h2>
                <small className={s.sectionDesc}>配置内声明的远端/文件节点集，支持热更新与批量健康测速。</small>
              </div>
            </div>
            {overview.proxyProviders.length === 0 ? (
              <div className={s.emptyState}>当前配置未声明独立 Proxy Provider（所有节点直接来自激活配置/订阅）。</div>
            ) : (
              <div className={s.cardGrid}>
                {overview.proxyProviders.map((provider) => {
                  const subInfo = provider.subscriptionInfo;
                  const pct = subInfo?.used !== null && subInfo?.used !== undefined && subInfo.total && subInfo.total > 0
                    ? Math.min(100, Math.round((subInfo.used / subInfo.total) * 100))
                    : null;
                  return (
                    <article key={provider.name} className={s.subCard}>
                      <div className={s.subCardHead}>
                        <strong>{provider.name}</strong>
                        <span className={s.badge}>{provider.vehicleType}</span>
                      </div>
                      <div className={s.metaRow}>
                        <span>可用节点：{provider.aliveCount} / {provider.nodeCount}</span>
                        <span>更新于：{formatDateTime(provider.updatedAt)}</span>
                      </div>
                      {pct !== null && subInfo && (
                        <div>
                          <div className={s.progressTrack}>
                            <div
                              className={`${s.progressBar} ${pct >= 90 ? s.progressBarDanger : pct >= 75 ? s.progressBarWarn : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className={s.metaRow} style={{ marginTop: 5 }}>
                            <span>已用 {formatBytes(subInfo.used)} / {formatBytes(subInfo.total)}</span>
                            <span>{pct}%</span>
                          </div>
                        </div>
                      )}
                      <div className={s.cardActions}>
                        {canWrite && (
                          <button
                            type="button"
                            className="u5-btn u5-btn-secondary"
                            disabled={busyAction !== null}
                            onClick={() => requestUpdateProxyProvider(provider.name)}
                          >
                            <RefreshCw size={13} aria-hidden="true" />
                            {busyAction === `provider:${provider.name}` ? '更新中…' : '更新提供者'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="u5-btn u5-btn-secondary"
                          disabled={busyAction !== null}
                          onClick={() => void handleHealthcheckProxyProvider(provider.name)}
                        >
                          <Gauge size={13} aria-hidden="true" />
                          {busyAction === `provider-hc:${provider.name}` ? '测速中…' : '健康测速'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Tab 3: 分流规则 */}
      {activeTab === 'rules' && (
        <section
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-rules`}
          className={s.tabpanel}
        >
          <div className={s.tabBarWrap}>
            <div className={`u5-capsule-seg ${s.segScroll}`} role="group" aria-label="分流规则视图">
              <button
                type="button"
                className={ruleSubTab === 'live' ? 'on' : ''}
                aria-pressed={ruleSubTab === 'live'}
                onClick={() => setRuleSubTab('live')}
              >
                生效规则
                <span className={s.tabCount}>{(rulesData?.total ?? overview.rulesSummary.total).toLocaleString('zh-CN')}</span>
              </button>
              <button
                type="button"
                className={ruleSubTab === 'providers' ? 'on' : ''}
                aria-pressed={ruleSubTab === 'providers'}
                onClick={() => setRuleSubTab('providers')}
              >
                规则集提供者
                <span className={s.tabCount}>{(rulesData?.providers ?? overview.ruleProviders).length}</span>
              </button>
              <button
                type="button"
                className={ruleSubTab === 'uci' ? 'on' : ''}
                aria-pressed={ruleSubTab === 'uci'}
                onClick={() => setRuleSubTab('uci')}
              >
                Nikki 自定义规则
                <span className={s.tabCount}>{(rulesData?.uciRules ?? overview.uciRules).length}</span>
              </button>
            </div>
          </div>

          {rulesError && (
            <div className="u5-alert u5-alert-bad" role="alert">
              <span className={s.bannerText}>
                <AlertTriangle size={14} aria-hidden="true" />
                {rulesError}
              </span>
            </div>
          )}

          {/* 子视图 1: 生效分流规则 */}
          {ruleSubTab === 'live' && (
            <div className={s.section}>
              <form
                className={s.toolbar}
                onSubmit={(event) => {
                  event.preventDefault();
                  setRuleOffset(0);
                  setRuleQueryApplied(ruleQueryInput);
                }}
              >
                <label className={`u5-search ${s.searchWrap}`}>
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    aria-label="搜索生效分流规则"
                    placeholder="搜索域名、IP、规则集或策略组（回车查询）…"
                    value={ruleQueryInput}
                    onChange={(event) => setRuleQueryInput(event.target.value)}
                  />
                </label>
                <select
                  className="u5-select"
                  aria-label="按规则类型筛选"
                  value={ruleTypeFilter}
                  onChange={(event) => {
                    setRuleTypeFilter(event.target.value);
                    setRuleOffset(0);
                  }}
                >
                  <option value="">全部类型</option>
                  {(rulesData?.typeCounts ?? overview.rulesSummary.topTypes).map((item) => (
                    <option key={item.type} value={item.type}>
                      {item.type} ({item.count})
                    </option>
                  ))}
                </select>
                <select
                  className="u5-select"
                  aria-label="按目标策略筛选"
                  value={ruleProxyFilter}
                  onChange={(event) => {
                    setRuleProxyFilter(event.target.value);
                    setRuleOffset(0);
                  }}
                >
                  <option value="">全部策略目标</option>
                  {(rulesData?.proxyCounts ?? overview.rulesSummary.topProxies).map((item) => (
                    <option key={item.proxy} value={item.proxy}>
                      {item.proxy} ({item.count})
                    </option>
                  ))}
                </select>
                <button type="submit" className="u5-btn u5-btn-secondary">
                  <ListFilter size={14} aria-hidden="true" />
                  筛选
                </button>
                <button
                  type="button"
                  className="u5-btn u5-btn-secondary"
                  disabled={rulesLoading}
                  onClick={() => setRulesRevision((v) => v + 1)}
                >
                  <RefreshCw size={14} className={rulesLoading ? s.spin : undefined} aria-hidden="true" />
                  刷新
                </button>
              </form>

              {rulesLoading && !rulesData ? (
                <ConsoleLoading label="正在读取分流规则" />
              ) : !rulesData || rulesData.items.length === 0 ? (
                <div className={s.emptyState}>暂无匹配的分流规则</div>
              ) : (
                <>
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="Mihomo 生效分流规则表"
                    className={`u5-pane-scroll ${s.tableRegion}`}
                  >
                    <table className={s.table}>
                      <thead>
                        <tr>
                          <th scope="col">#</th>
                          <th scope="col">规则类型</th>
                          <th scope="col">匹配内容</th>
                          <th scope="col">目标策略</th>
                          <th scope="col">状态 / 命中</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rulesData.items.map((rule) => (
                          <tr key={`${rule.index}-${rule.type}-${rule.payload}`}>
                            <td data-label="序号">{rule.index}</td>
                            <th scope="row" data-label="类型">
                              <span className={s.badge}>{rule.type}</span>
                            </th>
                            <td data-label="匹配内容" className={s.mono}>
                              {rule.payload || '（默认兜底 MATCH）'}
                            </td>
                            <td data-label="目标策略">
                              <span className={`${s.badge} ${
                                rule.proxy === 'DIRECT' ? s.badgeOk
                                  : rule.proxy.startsWith('REJECT') ? s.badgeDanger
                                    : s.badgeAccent
                              }`}>
                                {rule.proxy}
                              </span>
                            </td>
                            <td data-label="命中">
                              {rule.disabled ? (
                                <span className={`${s.badge} ${s.badgeWarn}`}>已禁用</span>
                              ) : rule.hitCount !== null ? (
                                <span>命中 {rule.hitCount.toLocaleString('zh-CN')} 次</span>
                              ) : rule.size !== null ? (
                                <span>{rule.size.toLocaleString('zh-CN')} 条</span>
                              ) : (
                                <span className={s.delayMute}>生效中</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className={s.pager}>
                    <span>
                      显示第 {rulesData.offset + 1}–{Math.min(rulesData.offset + rulesData.items.length, rulesData.filtered)} 条，
                      筛选命中 {rulesData.filtered.toLocaleString('zh-CN')} / 总计 {rulesData.total.toLocaleString('zh-CN')} 条
                    </span>
                    <div className={s.pagerBtns}>
                      <button
                        type="button"
                        className="u5-btn u5-btn-secondary"
                        disabled={rulesData.offset <= 0 || rulesLoading}
                        onClick={() => setRuleOffset((prev) => Math.max(0, prev - rulesData.limit))}
                      >
                        上一页
                      </button>
                      <span>第 {currentRulePage} / {totalRulePages} 页</span>
                      <button
                        type="button"
                        className="u5-btn u5-btn-secondary"
                        disabled={rulesData.offset + rulesData.limit >= rulesData.filtered || rulesLoading}
                        onClick={() => setRuleOffset((prev) => prev + rulesData.limit)}
                      >
                        下一页
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* 子视图 2: 规则集提供者 */}
          {ruleSubTab === 'providers' && (
            <div className={s.section}>
              <div className={s.sectionHead}>
                <div>
                  <h2 className={s.sectionTitle}>规则集提供者（Rule Providers）</h2>
                  <small className={s.sectionDesc}>远端 GEO / 域名 / IP 规则集，可单条热更新。</small>
                </div>
              </div>
              {(rulesData?.providers ?? overview.ruleProviders).length === 0 ? (
                <div className={s.emptyState}>当前配置未声明规则集提供者。</div>
              ) : (
                <div tabIndex={0} role="region" aria-label="规则集提供者表" className={`u5-pane-scroll ${s.tableRegion}`}>
                  <table className={s.table}>
                    <thead>
                      <tr>
                        <th scope="col">名称</th>
                        <th scope="col">行为 / 格式</th>
                        <th scope="col">来源</th>
                        <th scope="col">规则数</th>
                        <th scope="col">更新时间</th>
                        {canWrite && <th scope="col">操作</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {(rulesData?.providers ?? overview.ruleProviders).map((provider) => (
                        <tr key={provider.name}>
                          <th scope="row" data-label="名称">{provider.name}</th>
                          <td data-label="行为 / 格式">
                            <span className={s.badge}>{provider.behavior}</span>{' '}
                            <span className={s.badge}>{provider.format}</span>
                          </td>
                          <td data-label="来源">{provider.vehicleType}</td>
                          <td data-label="规则数">{provider.ruleCount.toLocaleString('zh-CN')}</td>
                          <td data-label="更新时间">{formatDateTime(provider.updatedAt)}</td>
                          {canWrite && (
                            <td data-label="操作">
                              <button
                                type="button"
                                className="u5-btn u5-btn-secondary"
                                disabled={busyAction !== null}
                                onClick={() => requestUpdateRuleProvider(provider.name)}
                              >
                                <RefreshCw size={13} aria-hidden="true" />
                                {busyAction === `rule-provider:${provider.name}` ? '更新中…' : '更新'}
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* 子视图 3: Nikki UCI 自定义规则 */}
          {ruleSubTab === 'uci' && (
            <div className={s.section}>
              <div className={s.sectionHead}>
                <div>
                  <h2 className={s.sectionTitle}>Nikki UCI 自定义分流规则</h2>
                  <small className={s.sectionDesc}>
                    Mixin 规则注入开关：
                    <strong>{(rulesData?.uciRulesEnabled ?? overview.nikki.uciRulesEnabled) ? '已开启' : '未开启（在路由器 Nikki Mixin 中启用后生效）'}</strong>
                    ；由「链路分析」托管的规则保持只读保护。
                  </small>
                </div>
                {canWrite && (
                  <button
                    type="button"
                    className="u5-btn u5-btn-primary"
                    disabled={busyAction !== null}
                    onClick={() => {
                      setRuleFormError('');
                      setRuleDraft({
                        type: 'DOMAIN-SUFFIX',
                        matcher: '',
                        node: ruleTargetOptions[0] ?? 'DIRECT',
                        noResolve: false,
                        enabled: true,
                        reloadAfter: true,
                      });
                    }}
                  >
                    <Plus size={14} aria-hidden="true" />
                    新增自定义规则
                  </button>
                )}
              </div>

              {(rulesData?.uciRules ?? overview.uciRules).length === 0 ? (
                <div className={s.emptyState}>Nikki UCI 中暂无自定义分流规则。</div>
              ) : (
                <div tabIndex={0} role="region" aria-label="Nikki 自定义规则表" className={`u5-pane-scroll ${s.tableRegion}`}>
                  <table className={s.table}>
                    <thead>
                      <tr>
                        <th scope="col">状态</th>
                        <th scope="col">类型</th>
                        <th scope="col">匹配表达式</th>
                        <th scope="col">目标策略</th>
                        <th scope="col">来源 / 操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(rulesData?.uciRules ?? overview.uciRules).map((rule) => (
                        <tr key={rule.id}>
                          <td data-label="状态">
                            <span className={`${s.badge} ${rule.enabled ? s.badgeOk : ''}`}>
                              {rule.enabled ? '已启用' : '已停用'}
                            </span>
                          </td>
                          <th scope="row" data-label="类型">
                            <span className={s.badge}>{rule.type}</span>
                            {rule.noResolve && <span className={s.badge} style={{ marginLeft: 4 }}>no-resolve</span>}
                          </th>
                          <td data-label="匹配表达式" className={s.mono}>{rule.matcher || '—'}</td>
                          <td data-label="目标策略">
                            <span className={`${s.badge} ${s.badgeAccent}`}>{rule.node}</span>
                          </td>
                          <td data-label="操作">
                            {rule.managedByHomeOps ? (
                              <Link href="/admin/netdash/v2/trace" prefetch={false} className="u5-btn u5-btn-secondary">
                                <Route size={12} aria-hidden="true" />
                                链路分析托管
                              </Link>
                            ) : canWrite ? (
                              <div className={s.actionRow}>
                                <button
                                  type="button"
                                  className="u5-btn u5-btn-secondary"
                                  disabled={busyAction !== null}
                                  onClick={() => requestToggleUciRule(rule)}
                                >
                                  {rule.enabled ? '停用' : '启用'}
                                </button>
                                <button
                                  type="button"
                                  className="u5-btn u5-btn-danger"
                                  disabled={busyAction !== null}
                                  onClick={() => requestDeleteUciRule(rule)}
                                >
                                  删除
                                </button>
                              </div>
                            ) : (
                              <span className={s.delayMute}>只读</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Tab 4: 运行配置与代理测速工作台 */}
      {activeTab === 'runtime' && (
        <section
          role="tabpanel"
          aria-labelledby={`${idPrefix}-tab-runtime`}
          className={s.tabpanel}
        >
          {/* 代理测速工作台 */}
          <div className={s.section}>
            <div className={s.sectionHead}>
              <div>
                <h2 className={s.sectionTitle}>
                  <Gauge size={15} aria-hidden="true" />
                  代理延迟测速工作台
                </h2>
                <small className={s.sectionDesc}>通过 Mihomo 内核对策略组全部候选节点发起实时延迟测试，并按延迟升序对比。</small>
              </div>
            </div>

            <div className={s.toolbar}>
              <select
                className="u5-select"
                aria-label="选择测速策略组"
                value={benchGroupName}
                onChange={(event) => setBenchGroupName(event.target.value)}
              >
                {overview.groups.map((group) => (
                  <option key={group.name} value={group.name}>
                    {group.name} ({group.totalCount})
                  </option>
                ))}
              </select>
              <select
                className="u5-select"
                aria-label="测速预设 URL"
                value={testUrlPreset}
                onChange={(event) => setTestUrlPreset(event.target.value)}
              >
                {TEST_URL_PRESETS.map((preset) => (
                  <option key={preset.url} value={preset.url}>{preset.label}</option>
                ))}
              </select>
              {testUrlPreset === '__custom__' && (
                <input
                  type="url"
                  className={`u5-input ${s.customUrlInput}`}
                  aria-label="自定义测速 URL"
                  placeholder="https://cp.cloudflare.com/generate_204"
                  value={customTestUrl}
                  onChange={(event) => setCustomTestUrl(event.target.value)}
                />
              )}
              <select
                className="u5-select"
                aria-label="测速超时"
                value={testTimeoutMs}
                onChange={(event) => setTestTimeoutMs(Number(event.target.value))}
              >
                <option value={3000}>3 秒</option>
                <option value={5000}>5 秒</option>
                <option value={8000}>8 秒</option>
                <option value={12000}>12 秒</option>
              </select>
              <button
                type="button"
                className="u5-btn u5-btn-primary"
                disabled={!overview.controllerReachable || !benchGroupName || busyAction !== null}
                onClick={() => void handleTestGroupDelay(benchGroupName)}
              >
                <Gauge size={14} aria-hidden="true" />
                {busyAction === `delay-group:${benchGroupName}` ? '测速中…' : '开始整组测速'}
              </button>
            </div>

            {rankedBenchRows.length > 0 ? (
              <div tabIndex={0} role="region" aria-label="节点延迟排行" className={`u5-pane-scroll ${s.tableRegion}`}>
                <table className={s.table}>
                  <thead>
                    <tr>
                      <th scope="col">排名</th>
                      <th scope="col">节点名称</th>
                      <th scope="col">协议 / 类型</th>
                      <th scope="col">延迟</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rankedBenchRows.map((row, idx) => {
                      const targetGroup = overview.groups.find((g) => g.name === benchGroupName);
                      const isTesting = Boolean(testingNodes[row.name]);
                      return (
                        <tr key={row.name}>
                          <td data-label="排名">{idx + 1}</td>
                          <th scope="row" data-label="节点">
                            {row.name}
                            {row.isCurrent && <span className={`${s.badge} ${s.badgeAccent}`} style={{ marginLeft: 6 }}>当前</span>}
                          </th>
                          <td data-label="类型"><span className={s.badge}>{row.type}</span></td>
                          <td data-label="延迟">
                            <span className={delayToneClass(row.delay)}>{delayText(row.delay)}</span>
                          </td>
                          <td data-label="操作">
                            <div className={s.actionRow}>
                              <button
                                type="button"
                                className="u5-btn u5-btn-secondary"
                                disabled={isTesting}
                                onClick={() => void handleTestSingleNode(row.name)}
                              >
                                {isTesting ? '测速中…' : '单测'}
                              </button>
                              {canWrite && targetGroup?.selectable && !row.isCurrent && (
                                <button
                                  type="button"
                                  className="u5-btn u5-btn-primary"
                                  disabled={busyAction !== null}
                                  onClick={() => requestSelectNode(targetGroup, row.name)}
                                >
                                  选用
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className={s.emptyState}>选择一个策略组并开始测速以对比节点延迟。</div>
            )}
          </div>

          {/* 日志级别与运行参数只读快照 */}
          <div className={s.section}>
            <div className={s.sectionHead}>
              <div>
                <h2 className={s.sectionTitle}>
                  <Sliders size={15} aria-hidden="true" />
                  核心运行参数（安全投影）
                </h2>
                <small className={s.sectionDesc}>仅展示非敏感运行参数；控制器密钥与代理认证凭据严格留在服务端。</small>
              </div>
              {canWrite && overview.controllerReachable && (
                <div className={s.actionRow}>
                  <select
                    className="u5-select"
                    aria-label="Mihomo 日志级别"
                    value={selectedLogLevel}
                    onChange={(event) => setSelectedLogLevel(event.target.value as ClashLogLevel)}
                  >
                    {LOG_LEVELS.map((level) => (
                      <option key={level} value={level}>日志级别：{level}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="u5-btn u5-btn-secondary"
                    disabled={busyAction !== null || selectedLogLevel === overview.runtime.logLevel}
                    onClick={requestLogLevelChange}
                  >
                    应用日志级别
                  </button>
                </div>
              )}
            </div>

            <dl className={s.factsGrid}>
              <div className={s.factCard}>
                <dt>Mihomo 核心版本</dt>
                <dd>{overview.mihomoVersion || overview.nikki.coreVersion || '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>Nikki 应用版本</dt>
                <dd>{overview.nikki.appVersion || '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>实时模式 / UCI 模式</dt>
                <dd>{overview.runtime.mode || '—'} / {overview.nikki.uciMode || '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>日志级别</dt>
                <dd>{overview.runtime.logLevel || overview.nikki.uciLogLevel || '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>混合代理端口 (mixed)</dt>
                <dd>{overview.runtime.mixedPort ?? '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>控制器端口</dt>
                <dd>{overview.nikki.apiPort ?? '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>Allow LAN / IPv6</dt>
                <dd>
                  {overview.runtime.allowLan === null ? '—' : overview.runtime.allowLan ? '允许' : '关闭'}
                  {' / '}
                  {overview.runtime.ipv6 === null ? '—' : overview.runtime.ipv6 ? '开启' : '关闭'}
                </dd>
              </div>
              <div className={s.factCard}>
                <dt>TUN 透明代理</dt>
                <dd>
                  {overview.runtime.tun
                    ? overview.runtime.tun.enable
                      ? `已启用 (${overview.runtime.tun.stack || '默认'}${overview.runtime.tun.device ? ` · ${overview.runtime.tun.device}` : ''})`
                      : '未启用'
                    : '—'}
                </dd>
              </div>
              <div className={s.factCard}>
                <dt>TProxy / Redir 端口</dt>
                <dd>{overview.runtime.tproxyPort ?? '—'} / {overview.runtime.redirPort ?? '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>快速重载 / 启动预检</dt>
                <dd>
                  {overview.nikki.fastReload ? '开启' : '关闭'} / {overview.nikki.testProfile ? '开启' : '关闭'}
                </dd>
              </div>
              <div className={s.factCard}>
                <dt>进程匹配模式</dt>
                <dd>{overview.runtime.findProcessMode || '—'}</dd>
              </div>
              <div className={s.factCard}>
                <dt>定时重启</dt>
                <dd>
                  {overview.nikki.scheduledRestart
                    ? overview.nikki.scheduledRestartCron || '已启用'
                    : '未启用'}
                </dd>
              </div>
            </dl>
          </div>
        </section>
      )}

      {/* 原生 <dialog>：统一变更确认弹窗 */}
      <dialog
        ref={confirmDialogRef}
        className={s.dialog}
        aria-labelledby={`${idPrefix}-confirm-title`}
        {...({ closedby: 'any' } as Record<string, string>)}
        onClose={(event) => {
          event.currentTarget.returnValue = '';
          setConfirmReq(null);
        }}
      >
        {confirmReq && (
          <>
            <div className={s.dialogHead}>
              <h1 id={`${idPrefix}-confirm-title`}>
                {confirmReq.danger
                  ? <ShieldAlert size={16} style={{ color: 'var(--u5-bad)' }} aria-hidden="true" />
                  : <ShieldCheck size={16} style={{ color: 'var(--u5-blue)' }} aria-hidden="true" />}
                {confirmReq.title}
              </h1>
            </div>
            <div className={s.dialogBody}>
              <p>{confirmReq.description}</p>
              {confirmReq.details.length > 0 && (
                <div className={s.diffBox}>
                  {confirmReq.details.map((line, i) => <div key={i}>{line}</div>)}
                </div>
              )}
              {confirmReq.checkboxLabel && (
                <label className={s.inlineCheck}>
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(event) => setConfirmChecked(event.target.checked)}
                  />
                  {confirmReq.checkboxLabel}
                </label>
              )}
            </div>
            <div className={s.dialogFoot}>
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                autoFocus
                onClick={() => {
                  confirmDialogRef.current?.close('cancel');
                  setConfirmReq(null);
                }}
              >
                取消
              </button>
              <button
                type="button"
                className={confirmReq.danger ? 'u5-btn u5-btn-danger-solid' : 'u5-btn u5-btn-primary'}
                onClick={() => void executeConfirm()}
              >
                {confirmReq.confirmText}
              </button>
            </div>
          </>
        )}
      </dialog>

      {/* 原生 <dialog>：新增 / 编辑 Nikki 订阅 */}
      <dialog
        ref={subDialogRef}
        className={s.dialog}
        aria-labelledby={`${idPrefix}-sub-title`}
        onClose={(event) => {
          event.currentTarget.returnValue = '';
          setSubDraft(null);
          setSubFormError('');
        }}
      >
        {subDraft && (
          <form onSubmit={(event) => void handleSaveSubscription(event)}>
            <div className={s.dialogHead}>
              <h1 id={`${idPrefix}-sub-title`}>
                <Server size={15} aria-hidden="true" />
                {subDraft.sectionId ? '编辑 Nikki 订阅' : '新增 Nikki 订阅'}
              </h1>
            </div>
            <div className={s.dialogBody}>
              <div className={s.formGrid}>
                <label className={`${s.field} ${s.fieldFull}`}>
                  <strong>订阅名称</strong>
                  <input
                    type="text"
                    className="u5-input"
                    required
                    maxLength={64}
                    autoFocus
                    placeholder="例如：主订阅-香港新加坡"
                    value={subDraft.name}
                    onChange={(event) => {
                      setSubDraft({ ...subDraft, name: event.target.value });
                      setSubFormError('');
                    }}
                  />
                </label>
                <label className={`${s.field} ${s.fieldFull}`}>
                  <strong>{subDraft.sectionId ? '订阅地址（留空保持原链接不变）' : '订阅地址（仅允许公网 HTTP/HTTPS）'}</strong>
                  <input
                    type="url"
                    className="u5-input"
                    required={!subDraft.sectionId}
                    placeholder={subDraft.sectionId ? '留空不覆盖路由器中保存的原始链接' : 'https://example.com/subscribe?token=...'}
                    value={subDraft.url}
                    onChange={(event) => {
                      setSubDraft({ ...subDraft, url: event.target.value });
                      setSubFormError('');
                    }}
                  />
                </label>
                <label className={`${s.field} ${s.fieldFull}`}>
                  <strong>独立流量信息地址（可选）</strong>
                  <input
                    type="url"
                    className="u5-input"
                    placeholder="留空则从订阅响应头读取 subscription-userinfo"
                    value={subDraft.infoUrl}
                    onChange={(event) => {
                      setSubDraft({ ...subDraft, infoUrl: event.target.value });
                      setSubFormError('');
                    }}
                  />
                </label>
                <label className={s.field}>
                  <strong>User-Agent</strong>
                  <select
                    className="u5-select"
                    value={subDraft.userAgent}
                    onChange={(event) => setSubDraft({ ...subDraft, userAgent: event.target.value })}
                  >
                    <option value="clash.meta">clash.meta</option>
                    <option value="mihomo">mihomo</option>
                    <option value="clash">clash</option>
                  </select>
                </label>
                <label className={s.field}>
                  <strong>更新优先策略</strong>
                  <select
                    className="u5-select"
                    value={subDraft.prefer}
                    onChange={(event) => setSubDraft({ ...subDraft, prefer: event.target.value as NikkiSubscriptionPrefer })}
                  >
                    <option value="remote">优先拉取远端 (remote)</option>
                    <option value="local">优先使用本地缓存 (local)</option>
                  </select>
                </label>
              </div>
              {subFormError && <div className="u5-alert u5-alert-bad" role="alert">{subFormError}</div>}
            </div>
            <div className={s.dialogFoot}>
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                onClick={() => {
                  subDialogRef.current?.close('cancel');
                  setSubDraft(null);
                }}
              >
                取消
              </button>
              <button type="submit" className="u5-btn u5-btn-primary">
                下一步：核对变更
              </button>
            </div>
          </form>
        )}
      </dialog>

      {/* 原生 <dialog>：新增 Nikki 自定义分流规则 */}
      <dialog
        ref={ruleDialogRef}
        className={s.dialog}
        aria-labelledby={`${idPrefix}-rule-title`}
        onClose={(event) => {
          event.currentTarget.returnValue = '';
          setRuleDraft(null);
          setRuleFormError('');
        }}
      >
        {ruleDraft && (
          <form onSubmit={(event) => void handleSaveCustomRule(event)}>
            <div className={s.dialogHead}>
              <h1 id={`${idPrefix}-rule-title`}>
                <ListFilter size={15} aria-hidden="true" />
                新增 Nikki 自定义分流规则
              </h1>
            </div>
            <div className={s.dialogBody}>
              <div className={s.formGrid}>
                <label className={s.field}>
                  <strong>规则类型</strong>
                  <select
                    className="u5-select"
                    autoFocus
                    value={ruleDraft.type}
                    onChange={(event) => {
                      setRuleDraft({ ...ruleDraft, type: event.target.value as NikkiRuleType });
                      setRuleFormError('');
                    }}
                  >
                    {NIKKI_RULE_TYPE_OPTIONS.map((type) => (
                      <option key={type} value={type}>{type}</option>
                    ))}
                  </select>
                </label>
                <label className={s.field}>
                  <strong>目标策略 / 动作</strong>
                  <select
                    className="u5-select"
                    value={ruleDraft.node}
                    onChange={(event) => setRuleDraft({ ...ruleDraft, node: event.target.value })}
                  >
                    {ruleTargetOptions.map((target) => (
                      <option key={target} value={target}>{target}</option>
                    ))}
                  </select>
                </label>
                {ruleDraft.type !== 'MATCH' && (
                  <label className={`${s.field} ${s.fieldFull}`}>
                    <strong>匹配表达式</strong>
                    <input
                      type="text"
                      className="u5-input"
                      required
                      maxLength={256}
                      placeholder={
                        ruleDraft.type === 'IP-CIDR' ? '例如：1.1.1.0/24'
                          : ruleDraft.type === 'DST-PORT' ? '例如：443 或 8000-9000'
                            : ruleDraft.type === 'GEOIP' ? '例如：CN'
                              : '例如：example.com'
                      }
                      value={ruleDraft.matcher}
                      onChange={(event) => {
                        setRuleDraft({ ...ruleDraft, matcher: event.target.value });
                        setRuleFormError('');
                      }}
                    />
                  </label>
                )}
              </div>

              {['IP-CIDR', 'IP-CIDR6', 'SRC-IP-CIDR', 'GEOIP'].includes(ruleDraft.type) && (
                <label className={s.inlineCheck}>
                  <input
                    type="checkbox"
                    checked={ruleDraft.noResolve}
                    onChange={(event) => setRuleDraft({ ...ruleDraft, noResolve: event.target.checked })}
                  />
                  附加 no-resolve（不触发 DNS 反查）
                </label>
              )}

              <label className={s.inlineCheck}>
                <input
                  type="checkbox"
                  checked={ruleDraft.reloadAfter}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, reloadAfter: event.target.checked })}
                />
                保存后立即重载 Nikki（若核心校验失败将自动回滚该规则）
              </label>

              {ruleFormError && <div className="u5-alert u5-alert-bad" role="alert">{ruleFormError}</div>}
            </div>
            <div className={s.dialogFoot}>
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                onClick={() => {
                  ruleDialogRef.current?.close('cancel');
                  setRuleDraft(null);
                }}
              >
                取消
              </button>
              <button type="submit" className="u5-btn u5-btn-primary">
                下一步：核对变更
              </button>
            </div>
          </form>
        )}
      </dialog>
    </div>
  );
}
