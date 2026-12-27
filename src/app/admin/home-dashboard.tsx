'use client';

import { PLUGIN_NAVIGATION_ITEMS } from '@/plugins/manifests';
import Image from 'next/image';
import Link from 'next/link';
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Cable,
  ExternalLink,
  Eye,
  EyeOff,
  FolderKanban,
  GripVertical,
  LayoutGrid,
  Link2,
  PanelRightOpen,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import LogoutButton from '@/app/admin/logout-button';
import HomeOpsLogo from '@/app/components/HomeOpsLogo';
import { useHomeOpsNavigation } from '@/app/components/homeops-navigation';
import InteractiveBackground from '@/app/components/InteractiveBackground';
import ThemeToggle from '@/app/components/ThemeToggle';
import { isHttpUrl, isInternalHref, isValidServiceHref } from '@/app/utils/home-service-href';

import type { MouseEvent as ReactMouseEvent, RefObject } from 'react';
import type { HomeLayoutConfig, HomeLayoutSectionId } from '@/app/server/home-layout.server';
import type {
  HomeServiceAccent,
  HomeServiceCard,
  HomeServiceGroupOption,
  HomeWidgetId,
  HomeWidgetOption,
} from '@/app/types/home-service.type';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

import styles from './admin-home.module.css';

interface SourceResult<T> {
  ok: boolean;
  data: T | null;
  error: string | null;
}

interface NetDashSummary {
  config: { ikuaiEnabled?: boolean };
  router?: { source: string; label: string };
  xiaomi?: SourceResult<XiaomiRouterDashboard> & { disabled?: boolean };
  ikuai?: SourceResult<{
    stream: { upload: number; download: number; connectNum: number } | null;
    onlineUser: { count: number } | null;
    verinfo: { version: string } | null;
    wanStatus: Array<{ interface: string }>;
    wanHistory: Array<{ interface: string; averageRtt: number; dropRate: number }>;
  }>;
  adguard: SourceResult<{
    stats: { blockRate: number } | null;
  }>;
  anomalies: Array<{ severity: 'info' | 'warning' | 'critical' }>;
  updatedAt: number;
}

interface NetDashApiResponse {
  success?: boolean;
  data?: NetDashSummary;
}

interface HomeWidgetStat {
  label: string;
  value: string;
  tone?: 'normal' | 'good' | 'warning';
}

interface HomeWidgetResult {
  id: HomeWidgetId;
  cardId?: string;
  ok: boolean;
  stats: HomeWidgetStat[];
  nowPlaying?: Array<{
    title: string;
    user: string;
    progress: number;
    isPaused: boolean;
  }>;
  error: string | null;
}

interface HomeWidgetsApiResponse {
  success?: boolean;
  data?: {
    widgets: HomeWidgetResult[];
    updatedAt: number;
  };
}

interface HomeLayoutApiResponse {
  success?: boolean;
  data?: {
    layout?: HomeLayoutConfig;
    message?: string;
  };
}

interface HomeServicesSaveResponse {
  data?: { cards: Array<HomeServiceCard & { builtIn?: boolean }> };
  error?: { message?: string };
}

interface HomeGroupsSaveResponse {
  data?: { groups: HomeServiceGroupOption[] };
  error?: { message?: string };
}

const NETDASH_OVERVIEW_PATH = '/admin/netdash/v2';
const SPEED_PATH = '/admin/netdash/v2/speed';
const FEATURE_GATED_INTERNAL_PREFIXES = [
  ...PLUGIN_NAVIGATION_ITEMS.map(item => item.href),
  '/admin/netdash',
  '/netdash',
  '/admin/smart-home',
  '/admin/backups',
  '/admin/operations',
] as const;

const DEFAULT_LAYOUT: HomeLayoutConfig = {
  version: 1,
  sections: [
    { id: 'network', visible: true },
    { id: 'widgets', visible: true },
    { id: 'links', visible: true },
  ],
};

const SECTION_META: Record<HomeLayoutSectionId, { label: string; description: string; ownerOnly?: boolean }> = {
  network: {
    label: '顶部网络状态',
    description: '路由器实时速率、在线设备、负载、DNS 拦截与异常告警',
    ownerOnly: true,
  },
  widgets: {
    label: '实时组件',
    description: '带实时状态数据的服务卡片（按分组呈现）',
  },
  links: {
    label: '快捷链接',
    description: '纯链接服务入口卡片（按分组呈现）',
  },
};

const ACCENT_OPTIONS: Array<{ id: HomeServiceAccent; label: string }> = [
  { id: 'cyan', label: '青色' },
  { id: 'green', label: '绿色' },
  { id: 'amber', label: '琥珀' },
  { id: 'pink', label: '洋红' },
  { id: 'violet', label: '紫色' },
];

function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  const unitIndex = Math.min(Math.floor(Math.log(bytesPerSecond) / Math.log(1024)), units.length - 1);
  const value = bytesPerSecond / (1024 ** unitIndex);
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatLoad(value: number | null | undefined): string {
  if (value == null) return '--';
  return `${(value <= 1 ? value * 100 : value).toFixed(0)}%`;
}

function normalizeProbePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function normalizeInternalPath(href: string): string {
  const trimmed = href.trim();
  const cut = trimmed.search(/[?#]/);
  const path = cut === -1 ? trimmed : trimmed.slice(0, cut);
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function isAdminOnlyHref(href: string): boolean {
  const path = normalizeInternalPath(href);
  return path === '/admin' || path.startsWith('/admin/') || path === '/netdash' || path.startsWith('/netdash/');
}

function isNetdashHref(href: string): boolean {
  const path = normalizeInternalPath(href);
  return path === '/admin/netdash' || path.startsWith('/admin/netdash/')
    || path === '/netdash' || path.startsWith('/netdash/');
}

function iconSrc(service: HomeServiceCard): string {
  const base = `/api/home/icons/${encodeURIComponent(service.id)}`;
  if (service.iconUrl) return `${base}?src=${encodeURIComponent(service.iconUrl)}`;
  return `${base}?v=2`;
}

function withoutBuiltIn(card: HomeServiceCard & { builtIn?: boolean }): HomeServiceCard {
  const next: HomeServiceCard & { builtIn?: boolean } = { ...card };
  delete next.builtIn;
  return next;
}

function widgetFor(
  widgets: HomeWidgetResult[],
  service: { id: string; widgetId: HomeWidgetId | null },
): HomeWidgetResult | undefined {
  return widgets.find((widget) => widget.cardId === service.id)
    ?? widgets.find((widget) => widget.cardId == null && widget.id === service.widgetId);
}

function placeCard(cards: HomeServiceCard[], updated: HomeServiceCard, isNew: boolean): HomeServiceCard[] {
  if (isNew) {
    let insertAt = cards.length;
    for (let i = cards.length - 1; i >= 0; i -= 1) {
      if (cards[i]?.group === updated.group) {
        insertAt = i + 1;
        break;
      }
    }
    return [...cards.slice(0, insertAt), updated, ...cards.slice(insertAt)];
  }
  const current = cards.find((card) => card.id === updated.id);
  if (!current) return cards;
  if (current.group === updated.group) {
    return cards.map((card) => (card.id === updated.id ? updated : card));
  }
  const without = cards.filter((card) => card.id !== updated.id);
  let index = without.length;
  for (let i = without.length - 1; i >= 0; i -= 1) {
    if (without[i]?.group === updated.group) {
      index = i + 1;
      break;
    }
  }
  return [...without.slice(0, index), updated, ...without.slice(index)];
}

function createEmptyCard(group: string, defaultWidget: HomeWidgetId | null): HomeServiceCard {
  return {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    description: '',
    href: '',
    group,
    accent: 'cyan',
    enabled: true,
    tier: 'primary',
    host: '',
    deploy: '',
    probePath: '',
    iconUrl: '',
    iconTreatment: 'normal',
    widgetId: defaultWidget,
  };
}

function isPointerOutside(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right
    || event.clientY < rect.top || event.clientY > rect.bottom;
}

/** 统一管理原生模态 <dialog> 的打开/关闭与 Safari light-dismiss 回退。 */
function useModalDialog(
  ref: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void,
  lightDismiss = false,
) {
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    if (!open || !lightDismiss) return;

    const supportsClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    if (supportsClosedBy) return;

    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isPointerOutside(event, dialog);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isPointerOutside(event, dialog)) onClose();
      pressedOutside = false;
    };
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, [lightDismiss, onClose, open, ref]);
}

function ServiceWidget({ widget, isLoading }: { widget: HomeWidgetResult | undefined; isLoading: boolean }) {
  if (isLoading && !widget) {
    return (
      <div className={styles.widgetLoading} aria-label="Widget 数据加载中">
        <i /><i /><i />
      </div>
    );
  }
  if (!widget?.ok) {
    return <div className={styles.widgetError}>{widget?.error ?? '数据暂不可用'}</div>;
  }
  const playing = widget.nowPlaying?.[0];
  return (
    <div className={styles.widgetPanel}>
      <div className={styles.widgetStats}>
        {widget.stats.map((stat) => (
          <span key={stat.label}>
            <small>{stat.label}</small>
            <strong className={stat.tone ? styles[`widgetTone${stat.tone}`] : undefined}>{stat.value}</strong>
          </span>
        ))}
      </div>
      {playing && (
        <div className={styles.nowPlaying}>
          <span>
            <i>{playing.isPaused ? 'Ⅱ' : '▶'}</i>
            <b title={playing.title}>{playing.title}</b>
            <small>{playing.user}</small>
          </span>
          <span className={styles.nowPlayingTrack}>
            <i style={{ width: `${playing.progress}%` }} />
          </span>
        </div>
      )}
    </div>
  );
}

/** 同源的绝对地址也留在当前窗口，避免主屏幕应用打开带工具栏的浏览器。 */
function openSameOrigin(event: ReactMouseEvent<HTMLAnchorElement>) {
  const link = event.currentTarget;
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      link.origin !== window.location.origin || !isHttpUrl(link.href)) return;
  event.preventDefault();
  window.location.assign(link.href);
}

function ServiceCard({
  service,
  widget,
  isWidgetsLoading,
  editing,
  groups,
  saving,
  canMovePrev,
  canMoveNext,
  onReorder,
  onMove,
  onToggleHidden,
  onEdit,
  onDelete,
}: {
  service: HomeServiceCard;
  widget: HomeWidgetResult | undefined;
  isWidgetsLoading: boolean;
  editing: boolean;
  groups: HomeServiceGroupOption[];
  saving: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  onReorder: (service: HomeServiceCard, direction: 'prev' | 'next') => void;
  onMove: (service: HomeServiceCard, group: string) => void;
  onToggleHidden: (service: HomeServiceCard) => void;
  onEdit: (service: HomeServiceCard) => void;
  onDelete: (service: HomeServiceCard) => void;
}) {
  const internal = isInternalHref(service.href);
  const className = [
    styles.serviceCard,
    service.widgetId && service.enabled ? styles.serviceCardWithWidget : '',
    styles[`accent${service.accent}`],
    editing ? styles.serviceCardEditing : '',
    service.enabled ? '' : styles.serviceCardHidden,
  ].filter(Boolean).join(' ');

  const openIcon = internal
    ? <ArrowUpRight className={styles.externalIcon} size={14} aria-hidden="true" />
    : <ExternalLink className={styles.externalIcon} size={13} aria-hidden="true" />;

  const body = (
    <>
      <span className={styles.serviceCardMain}>
        <span className={`${styles.serviceIcon} ${service.iconTreatment === 'invert' ? styles.serviceIconInvert : ''}`}>
          <Image
            src={iconSrc(service)}
            alt=""
            width={25}
            height={25}
            className={styles.serviceIconImage}
            unoptimized
          />
        </span>
        <span className={styles.serviceCopy}>
          <strong>
            {service.name}
            {!service.enabled && <em className={styles.hiddenBadge}>已隐藏</em>}
          </strong>
          <small>{service.description}</small>
        </span>
        {editing ? (
          internal ? (
            <Link href={service.href} className={styles.externalIcon} aria-label={`打开 ${service.name}`}>
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          ) : (
            <a href={service.href} onClick={openSameOrigin} target="_blank" rel="noreferrer" className={styles.externalIcon} aria-label={`打开 ${service.name}`}>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          )
        ) : openIcon}
      </span>
      {service.widgetId && service.enabled && <ServiceWidget widget={widget} isLoading={isWidgetsLoading} />}
      {editing && (
        <span className={styles.editBar}>
          <button
            type="button"
            className={styles.editIconBtn}
            disabled={saving || !canMovePrev}
            aria-label={`前移 ${service.name}`}
            title="组内前移"
            onClick={() => onReorder(service, 'prev')}
          >
            <ArrowLeft size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.editIconBtn}
            disabled={saving || !canMoveNext}
            aria-label={`后移 ${service.name}`}
            title="组内后移"
            onClick={() => onReorder(service, 'next')}
          >
            <ArrowRight size={12} aria-hidden="true" />
          </button>
          <select
            aria-label={`${service.name} 的分组`}
            value={service.group}
            disabled={saving}
            onChange={(event) => onMove(service, event.target.value)}
          >
            {groups.map((group) => (
              <option key={group.id} value={group.id}>{group.label}</option>
            ))}
          </select>
          <button type="button" disabled={saving} onClick={() => onToggleHidden(service)}>
            {service.enabled ? '隐藏' : '显示'}
          </button>
          <button type="button" disabled={saving} onClick={() => onEdit(service)}>配置</button>
          <button type="button" className={styles.editDelete} disabled={saving} onClick={() => onDelete(service)}>删除</button>
        </span>
      )}
    </>
  );

  if (editing) return <div className={className}>{body}</div>;
  if (internal) {
    return (
      <Link href={service.href} className={className}>
        {body}
      </Link>
    );
  }
  return (
    <a href={service.href} onClick={openSameOrigin} target="_blank" rel="noreferrer" className={className}>
      {body}
    </a>
  );
}

interface HomeDashboardProps {
  initialServices: HomeServiceCard[];
  serviceGroups: HomeServiceGroupOption[];
  widgetOptions: HomeWidgetOption[];
  username: string;
  isOwner: boolean;
}

interface DraftState {
  card: HomeServiceCard;
  isNew: boolean;
}

export default function HomeDashboard({
  initialServices,
  serviceGroups,
  widgetOptions,
  username,
  isOwner,
}: HomeDashboardProps) {
  const navGroups = useHomeOpsNavigation(isOwner);

  const [layout, setLayout] = useState<HomeLayoutConfig>(DEFAULT_LAYOUT);
  const [layoutReady, setLayoutReady] = useState(false);
  const [layoutSaving, setLayoutSaving] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [isLayoutOpen, setIsLayoutOpen] = useState(false);
  const [draggingSection, setDraggingSection] = useState<HomeLayoutSectionId | null>(null);
  const [dragOverSection, setDragOverSection] = useState<HomeLayoutSectionId | null>(null);

  const [network, setNetwork] = useState<NetDashSummary | null>(null);
  const [networkError, setNetworkError] = useState(false);
  const [widgets, setWidgets] = useState<HomeWidgetResult[]>([]);
  const [isWidgetsLoading, setIsWidgetsLoading] = useState(true);
  const [widgetsUpdatedAt, setWidgetsUpdatedAt] = useState<number | null>(null);

  const [services, setServices] = useState(initialServices);
  const [groups, setGroups] = useState(serviceGroups);
  const [query, setQuery] = useState('');

  const [isControlPanelOpen, setIsControlPanelOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftState, setDraftState] = useState<DraftState | null>(null);
  const [draftError, setDraftError] = useState('');
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [isGroupsOpen, setIsGroupsOpen] = useState(false);
  const [groupDrafts, setGroupDrafts] = useState<HomeServiceGroupOption[]>([]);
  const [groupsSaving, setGroupsSaving] = useState(false);
  const [groupsError, setGroupsError] = useState('');

  const searchInputRef = useRef<HTMLInputElement>(null);
  const controlDialogRef = useRef<HTMLDialogElement>(null);
  const layoutDialogRef = useRef<HTMLDialogElement>(null);
  const editorDialogRef = useRef<HTMLDialogElement>(null);
  const groupsDialogRef = useRef<HTMLDialogElement>(null);

  const servicesRef = useRef(initialServices);
  const pendingCards = useRef<HomeServiceCard[] | null>(null);
  const writingCards = useRef(false);

  const layoutRef = useRef<HomeLayoutConfig>(DEFAULT_LAYOUT);
  const lastSavedLayoutRef = useRef<HomeLayoutConfig>(DEFAULT_LAYOUT);
  const pendingLayout = useRef<HomeLayoutConfig | null>(null);
  const writingLayout = useRef(false);

  const controlTitleId = useId();
  const layoutTitleId = useId();
  const editorTitleId = useId();
  const groupsTitleId = useId();

  // 从服务端加载当前登录用户的首页布局配置（显隐与排序持久化）。
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch('/api/home/layout', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json() as HomeLayoutApiResponse;
        if (!controller.signal.aborted && result.success && result.data?.layout) {
          layoutRef.current = result.data.layout;
          lastSavedLayoutRef.current = result.data.layout;
          setLayout(result.data.layout);
          setLayoutError(null);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error('读取首页用户布局失败，回退默认布局:', error);
        }
      } finally {
        if (!controller.signal.aborted) setLayoutReady(true);
      }
    })();
    return () => controller.abort();
  }, []);

  const navHrefs = useMemo(
    () => new Set(navGroups.flatMap((group) => group.items.map((item) => normalizeInternalPath(item.href)))),
    [navGroups],
  );
  const canShowNetworkOverview = isOwner && navHrefs.has(NETDASH_OVERVIEW_PATH);
  const isNetdashModuleEnabled = canShowNetworkOverview || (isOwner && navHrefs.has(SPEED_PATH));

  const isSectionPermitted = useCallback((id: HomeLayoutSectionId) => {
    if (id === 'network') return canShowNetworkOverview;
    return true;
  }, [canShowNetworkOverview]);

  const isServiceCardPermitted = useCallback((service: HomeServiceCard) => {
    if (!isOwner) {
      if (isAdminOnlyHref(service.href) || service.widgetId === 'myspeed') return false;
      return true;
    }
    if (editing) return true;
    if (isNetdashHref(service.href) || service.widgetId === 'myspeed') {
      return isNetdashModuleEnabled;
    }
    if (isInternalHref(service.href)) {
      const path = normalizeInternalPath(service.href);
      const isGated = FEATURE_GATED_INTERNAL_PREFIXES.some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      );
      if (isGated && !navHrefs.has(path)) return false;
    }
    return true;
  }, [editing, isNetdashModuleEnabled, isOwner, navHrefs]);

  const sectionVisibleMap = useMemo(() => {
    const map = new Map<HomeLayoutSectionId, boolean>();
    for (const item of layout.sections) map.set(item.id, item.visible);
    return map;
  }, [layout.sections]);

  const isNetworkVisible = canShowNetworkOverview && (sectionVisibleMap.get('network') ?? true);
  const isWidgetsVisible = sectionVisibleMap.get('widgets') ?? true;
  const isLinksVisible = sectionVisibleMap.get('links') ?? true;

  const fetchNetwork = useCallback(async () => {
    try {
      const response = await fetch('/api/netdash', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json() as NetDashApiResponse;
      if (!result.success || !result.data) throw new Error('响应数据不可用');
      setNetwork(result.data);
      setNetworkError(false);
    } catch {
      setNetworkError(true);
    }
  }, []);

  const fetchWidgets = useCallback(async () => {
    try {
      const response = await fetch('/api/home/widgets', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json() as HomeWidgetsApiResponse;
      if (!result.success || !Array.isArray(result.data?.widgets)) throw new Error('响应数据不可用');
      setWidgets(result.data.widgets);
      setWidgetsUpdatedAt(result.data.updatedAt);
    } catch {
      setWidgets([]);
    } finally {
      setIsWidgetsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!layoutReady || !isNetworkVisible) return;
    const initialTimer = window.setTimeout(() => void fetchNetwork(), 0);
    const interval = window.setInterval(() => void fetchNetwork(), 10_000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [fetchNetwork, isNetworkVisible, layoutReady]);

  useEffect(() => {
    if (!layoutReady || !isWidgetsVisible) return;
    const initialTimer = window.setTimeout(() => void fetchWidgets(), 0);
    const interval = window.setInterval(() => void fetchWidgets(), 30_000);
    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(interval);
    };
  }, [fetchWidgets, isWidgetsVisible, layoutReady]);

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      if (editorDialogRef.current?.open || layoutDialogRef.current?.open || groupsDialogRef.current?.open) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  const closeControlPanel = useCallback(() => setIsControlPanelOpen(false), []);
  const closeLayoutDialog = useCallback(() => setIsLayoutOpen(false), []);
  const closeEditorDialog = useCallback(() => {
    setDraftState(null);
    setDraftError('');
  }, []);
  const closeGroupsDialog = useCallback(() => {
    setIsGroupsOpen(false);
    setGroupsError('');
  }, []);

  useModalDialog(controlDialogRef, isControlPanelOpen, closeControlPanel, true);
  useModalDialog(layoutDialogRef, isLayoutOpen, closeLayoutDialog, true);
  useModalDialog(editorDialogRef, Boolean(draftState), closeEditorDialog, false);
  useModalDialog(groupsDialogRef, isGroupsOpen, closeGroupsDialog, false);

  const persistLayout = useCallback(async (next: HomeLayoutConfig) => {
    layoutRef.current = next;
    setLayout(next);
    pendingLayout.current = next;
    if (writingLayout.current) return;
    writingLayout.current = true;
    setLayoutSaving(true);
    setLayoutError(null);
    try {
      while (pendingLayout.current) {
        const payload = pendingLayout.current;
        pendingLayout.current = null;
        try {
          const response = await fetch('/api/home/layout', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sections: payload.sections }),
          });
          const result = await response.json() as HomeLayoutApiResponse;
          if (!response.ok || !result.success || !result.data?.layout) {
            throw new Error(result.data?.message ?? '保存首页布局失败');
          }
          lastSavedLayoutRef.current = result.data.layout;
          if (pendingLayout.current) continue;
          layoutRef.current = result.data.layout;
          setLayout(result.data.layout);
        } catch (error) {
          setLayoutError(error instanceof Error ? error.message : '保存首页布局失败');
          if (!pendingLayout.current) {
            layoutRef.current = lastSavedLayoutRef.current;
            setLayout(lastSavedLayoutRef.current);
            break;
          }
        }
      }
    } finally {
      writingLayout.current = false;
      setLayoutSaving(false);
    }
  }, []);

  const toggleLayoutSection = useCallback((id: HomeLayoutSectionId) => {
    const nextSections = layoutRef.current.sections.map((item) => (
      item.id === id ? { ...item, visible: !item.visible } : item
    ));
    void persistLayout({ version: 1, sections: nextSections });
  }, [persistLayout]);

  const moveLayoutSection = useCallback((id: HomeLayoutSectionId, direction: 'up' | 'down') => {
    const permittedItems = layoutRef.current.sections.filter((item) => isSectionPermitted(item.id));
    const pos = permittedItems.findIndex((item) => item.id === id);
    const targetPos = direction === 'up' ? pos - 1 : pos + 1;
    if (pos < 0 || targetPos < 0 || targetPos >= permittedItems.length) return;
    const neighborId = permittedItems[targetPos].id;
    const nextSections = [...layoutRef.current.sections];
    const fromIndex = nextSections.findIndex((item) => item.id === id);
    const toIndex = nextSections.findIndex((item) => item.id === neighborId);
    if (fromIndex < 0 || toIndex < 0) return;
    [nextSections[fromIndex], nextSections[toIndex]] = [nextSections[toIndex], nextSections[fromIndex]];
    void persistLayout({ version: 1, sections: nextSections });
  }, [isSectionPermitted, persistLayout]);

  const dropLayoutSection = useCallback((sourceId: HomeLayoutSectionId, targetId: HomeLayoutSectionId) => {
    if (sourceId === targetId) return;
    const nextSections = [...layoutRef.current.sections];
    const fromIndex = nextSections.findIndex((item) => item.id === sourceId);
    const toIndex = nextSections.findIndex((item) => item.id === targetId);
    if (fromIndex < 0 || toIndex < 0) return;
    const [moved] = nextSections.splice(fromIndex, 1);
    nextSections.splice(toIndex, 0, moved);
    void persistLayout({ version: 1, sections: nextSections });
  }, [persistLayout]);

  const persistServices = useCallback(async (next: HomeServiceCard[]) => {
    servicesRef.current = next;
    setServices(next);
    pendingCards.current = next;
    if (writingCards.current) return;
    writingCards.current = true;
    setSaving(true);
    setEditError(null);
    let savedAny = false;
    try {
      while (pendingCards.current) {
        const payload = pendingCards.current;
        pendingCards.current = null;
        try {
          const response = await fetch('/api/v1/admin/home/services', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cards: payload }),
          });
          const result = await response.json() as HomeServicesSaveResponse;
          if (!response.ok || !result.data) throw new Error(result.error?.message ?? '保存首页卡片失败');
          savedAny = true;
          if (pendingCards.current) continue;
          const saved = result.data.cards.map(withoutBuiltIn);
          servicesRef.current = saved;
          setServices(saved);
        } catch (error) {
          setEditError(error instanceof Error ? error.message : '保存首页卡片失败');
          if (!pendingCards.current) break;
        }
      }
      if (savedAny) void fetchWidgets();
    } finally {
      writingCards.current = false;
      setSaving(false);
    }
  }, [fetchWidgets]);

  const reorderService = useCallback((service: HomeServiceCard, direction: 'prev' | 'next') => {
    const hasWidget = Boolean(service.widgetId);
    const current = servicesRef.current;
    const peers = current.filter((card) => card.group === service.group && Boolean(card.widgetId) === hasWidget);
    const pos = peers.findIndex((card) => card.id === service.id);
    const targetPos = direction === 'prev' ? pos - 1 : pos + 1;
    if (pos < 0 || targetPos < 0 || targetPos >= peers.length) return;
    const fromIndex = current.findIndex((card) => card.id === service.id);
    const toIndex = current.findIndex((card) => card.id === peers[targetPos].id);
    if (fromIndex < 0 || toIndex < 0) return;
    const next = [...current];
    [next[fromIndex], next[toIndex]] = [next[toIndex], next[fromIndex]];
    void persistServices(next);
  }, [persistServices]);

  const moveService = useCallback((service: HomeServiceCard, group: string) => {
    if (service.group === group) return;
    void persistServices(placeCard(servicesRef.current, { ...service, group }, false));
  }, [persistServices]);

  const toggleHidden = useCallback((service: HomeServiceCard) => {
    const next = servicesRef.current.map((card) => (
      card.id === service.id ? { ...card, enabled: !card.enabled } : card
    ));
    void persistServices(next);
  }, [persistServices]);

  const deleteService = useCallback((service: HomeServiceCard) => {
    if (!window.confirm(`删除服务「${service.name}」？`)) return;
    setDraftState((current) => (current?.card.id === service.id ? null : current));
    void persistServices(servicesRef.current.filter((card) => card.id !== service.id));
  }, [persistServices]);

  const openCreateCard = useCallback((defaultWidget: HomeWidgetId | null = null) => {
    const defaultGroup = groups[0]?.id ?? 'core';
    setDraftError('');
    setDraftState({ card: createEmptyCard(defaultGroup, defaultWidget), isNew: true });
  }, [groups]);

  const saveDraft = useCallback(() => {
    if (!draftState) return;
    const { card, isNew } = draftState;
    if (!card.name.trim()) {
      setDraftError('请输入服务名称');
      return;
    }
    if (!isValidServiceHref(card.href)) {
      setDraftError('请输入有效的站内路径（以 / 开头）或 HTTP/HTTPS 地址');
      return;
    }
    if (card.iconUrl.trim() && !isHttpUrl(card.iconUrl)) {
      setDraftError('图标地址必须是 HTTP 或 HTTPS 地址');
      return;
    }
    const updated: HomeServiceCard = {
      ...card,
      name: card.name.trim(),
      description: card.description.trim(),
      href: card.href.trim(),
      host: (card.host ?? '').trim(),
      iconUrl: card.iconUrl.trim(),
      probePath: normalizeProbePath(card.probePath ?? ''),
    };
    void persistServices(placeCard(servicesRef.current, updated, isNew));
    setDraftState(null);
    setDraftError('');
  }, [draftState, persistServices]);

  const openGroupsManager = useCallback(() => {
    setGroupDrafts(groups.map((item) => ({ ...item })));
    setGroupsError('');
    setIsGroupsOpen(true);
  }, [groups]);

  const saveGroups = useCallback(async () => {
    if (groupDrafts.length === 0) {
      setGroupsError('至少需要保留一个分组');
      return;
    }
    for (let i = 0; i < groupDrafts.length; i += 1) {
      if (!groupDrafts[i].label.trim()) {
        setGroupsError(`第 ${i + 1} 个分组的名称不能为空`);
        return;
      }
    }
    setGroupsSaving(true);
    setGroupsError('');
    try {
      const response = await fetch('/api/v1/admin/home/groups', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          groups: groupDrafts.map((item) => ({
            id: item.id,
            label: item.label.trim(),
            short: item.short.trim(),
          })),
        }),
      });
      const result = await response.json() as HomeGroupsSaveResponse;
      if (!response.ok || !result.data?.groups) {
        throw new Error(result.error?.message ?? '保存首页分组失败');
      }
      setGroups(result.data.groups);
      setIsGroupsOpen(false);
    } catch (error) {
      setGroupsError(error instanceof Error ? error.message : '保存首页分组失败');
    } finally {
      setGroupsSaving(false);
    }
  }, [groupDrafts]);

  // 网络遥测数据解析
  const ikuai = network?.ikuai?.data;
  const isXiaomiActive = Boolean(network?.xiaomi && !network.xiaomi.disabled);
  const xiaomi = network?.xiaomi?.data;
  const hasRouterTelemetry = Boolean(network?.config.ikuaiEnabled || isXiaomiActive);
  const routerOk = isXiaomiActive ? network?.xiaomi?.ok : network?.ikuai?.ok;
  const routerUpload = isXiaomiActive ? xiaomi?.metrics.uploadBytesPerSecond : ikuai?.stream?.upload;
  const routerDownload = isXiaomiActive ? xiaomi?.metrics.downloadBytesPerSecond : ikuai?.stream?.download;
  const primaryWan = ikuai?.wanStatus[0]?.interface;
  const latestQuality = (ikuai?.wanHistory ?? []).filter(
    (point) => !primaryWan || point.interface === primaryWan,
  ).at(-1);
  const criticalCount = network?.anomalies.filter((item) => item.severity === 'critical').length ?? 0;
  const warningCount = network?.anomalies.filter((item) => item.severity === 'warning').length ?? 0;

  // 按搜索词、编辑态和分组整理组件卡片与快捷链接卡片
  const normalizedQuery = query.trim().toLowerCase();
  const matchesQuery = useCallback((service: HomeServiceCard) => {
    if (!normalizedQuery) return true;
    return `${service.name} ${service.description} ${service.host ?? ''}`.toLowerCase().includes(normalizedQuery);
  }, [normalizedQuery]);

  const widgetGroups = useMemo(() => (
    groups.map((group) => ({
      ...group,
      services: services.filter((service) => (
        (editing || service.enabled)
        && isServiceCardPermitted(service)
        && Boolean(service.widgetId)
        && service.group === group.id
        && matchesQuery(service)
      )),
    })).filter((group) => group.services.length > 0)
  ), [editing, groups, isServiceCardPermitted, matchesQuery, services]);

  const linkGroups = useMemo(() => (
    groups.map((group) => ({
      ...group,
      services: services.filter((service) => (
        (editing || service.enabled)
        && isServiceCardPermitted(service)
        && !service.widgetId
        && service.group === group.id
        && matchesQuery(service)
      )),
    })).filter((group) => group.services.length > 0)
  ), [editing, groups, isServiceCardPermitted, matchesQuery, services]);

  const totalWidgetCount = useMemo(
    () => widgetGroups.reduce((sum, group) => sum + group.services.length, 0),
    [widgetGroups],
  );
  const totalLinkCount = useMemo(
    () => linkGroups.reduce((sum, group) => sum + group.services.length, 0),
    [linkGroups],
  );

  const visibleSections = useMemo(
    () => layout.sections.filter((section) => section.visible && isSectionPermitted(section.id)),
    [isSectionPermitted, layout.sections],
  );

  const configurableSections = useMemo(
    () => layout.sections.filter((section) => isSectionPermitted(section.id)),
    [isSectionPermitted, layout.sections],
  );

  const hiddenMatchCount = useMemo(() => {
    if (!normalizedQuery) return 0;
    let hidden = 0;
    if (!isWidgetsVisible) hidden += totalWidgetCount;
    if (!isLinksVisible) hidden += totalLinkCount;
    return hidden;
  }, [isLinksVisible, isWidgetsVisible, normalizedQuery, totalLinkCount, totalWidgetCount]);

  const renderNetworkSection = () => {
    if (!canShowNetworkOverview) return null;
    if (network && !hasRouterTelemetry && !networkError) {
      return (
        <section key="network" className={styles.networkPlaceholder} aria-label="网络状态">
          <Link href="/admin/netdash/v2" className={styles.networkPlaceholderLink}>
            <span className={styles.networkCardIdentity}>
              <span className={`${styles.networkStatusDot} ${styles.networkStatusIdle}`} />
              <span>
                <strong>网络状态</strong>
                <small>未启用路由器遥测</small>
              </span>
              <ArrowUpRight size={13} aria-hidden="true" />
            </span>
            <span className={styles.networkFallback}>
              <span>尚未启用路由器数据源，可在网关设置中接入或隐藏此区块</span>
              <strong>查看网络概览</strong>
            </span>
          </Link>
        </section>
      );
    }

    return (
      <section key="network" className={styles.networkCard} aria-label="网络状态">
        <Link href="/admin/netdash/v2" className={styles.networkCardIdentity}>
          <span
            className={`${styles.networkStatusDot} ${
              networkError || (network && !routerOk)
                ? styles.networkStatusDown
                : !network
                  ? styles.networkStatusIdle
                  : ''
            }`}
          />
          <span>
            <strong>网络状态</strong>
            <small>
              {networkError || (network && !routerOk)
                ? '遥测暂不可用'
                : !network
                  ? '正在读取遥测…'
                  : isXiaomiActive
                    ? `${network.router?.label ?? '路由器'} ${xiaomi?.hardware ?? ''} · ${xiaomi?.firmware ?? '--'}`
                    : `iKuai ${ikuai?.verinfo?.version ?? '--'} · ${primaryWan ?? 'WAN'}`}
            </small>
          </span>
          <ArrowUpRight size={13} aria-hidden="true" />
        </Link>
        <div className={styles.networkCardMetrics}>
          <span><small>上传</small><strong className={styles.networkUp}>↑ {routerUpload == null ? '--' : formatSpeed(routerUpload)}</strong></span>
          <span><small>下载</small><strong className={styles.networkDown}>↓ {routerDownload == null ? '--' : formatSpeed(routerDownload)}</strong></span>
          <span><small>在线设备</small><strong>{isXiaomiActive ? xiaomi?.metrics.onlineDevices ?? '--' : ikuai?.onlineUser?.count ?? '--'}</strong></span>
          <span><small>{isXiaomiActive ? '内存' : '连接数'}</small><strong>{isXiaomiActive ? formatLoad(xiaomi?.metrics.memoryUsage) : ikuai?.stream?.connectNum?.toLocaleString('zh-CN') ?? '--'}</strong></span>
          <span><small>{isXiaomiActive ? 'CPU' : 'RTT / 丢包'}</small><strong>{isXiaomiActive ? formatLoad(xiaomi?.metrics.cpuLoad) : latestQuality ? `${latestQuality.averageRtt.toFixed(0)} ms · ${latestQuality.dropRate.toFixed(2)}%` : '--'}</strong></span>
          <span><small>DNS 拦截</small><strong>{network?.adguard.data?.stats ? `${network.adguard.data.stats.blockRate.toFixed(1)}%` : '--'}</strong></span>
        </div>
        {(criticalCount > 0 || warningCount > 0) && (
          <Link href="/admin/netdash/v2" className={styles.networkAlerts}>
            {criticalCount} 严重 · {warningCount} 警告
          </Link>
        )}
      </section>
    );
  };

  const renderServiceBlock = (kind: 'widgets' | 'links') => {
    const isWidgetBlock = kind === 'widgets';
    const blockGroups = isWidgetBlock ? widgetGroups : linkGroups;
    const totalCount = isWidgetBlock ? totalWidgetCount : totalLinkCount;
    const BlockIcon = isWidgetBlock ? LayoutGrid : Link2;
    const title = isWidgetBlock ? '实时组件' : '快捷链接';
    const meta = isWidgetBlock ? 'WIDGETS' : 'QUICK LINKS';

    if (blockGroups.length === 0 && !editing) return null;

    return (
      <section key={kind} className={styles.blockSection} aria-labelledby={`block-${kind}`}>
        <div className={styles.blockHeader}>
          <div className={styles.blockHeaderMain}>
            <span className={styles.blockIcon} aria-hidden="true">
              <BlockIcon size={14} />
            </span>
            <h2 id={`block-${kind}`}>{title}</h2>
            <span className={styles.blockMeta}>{meta}</span>
          </div>
          <span className={styles.blockCount}>{totalCount} 项</span>
        </div>

        {blockGroups.length > 0 ? blockGroups.map((group) => (
          <div key={`${kind}-${group.id}`} className={styles.serviceSection} aria-labelledby={`service-${kind}-${group.id}`}>
            <div className={styles.sectionHead}>
              <div>
                <h3 id={`service-${kind}-${group.id}`}>{group.label}</h3>
                {group.short && <span>{group.short}</span>}
              </div>
              <span className={styles.sectionRule} />
              <b>{String(group.services.length).padStart(2, '0')}</b>
            </div>
            <div className={`${styles.serviceGrid} ${isWidgetBlock ? styles.serviceGridWidgets : styles.serviceGridLinks}`}>
              {group.services.map((service, index) => (
                <ServiceCard
                  key={service.id}
                  service={service}
                  widget={isWidgetBlock ? widgetFor(widgets, service) : undefined}
                  isWidgetsLoading={isWidgetBlock && isWidgetsLoading}
                  editing={editing}
                  groups={groups}
                  saving={saving}
                  canMovePrev={index > 0}
                  canMoveNext={index < group.services.length - 1}
                  onReorder={reorderService}
                  onMove={moveService}
                  onToggleHidden={toggleHidden}
                  onDelete={deleteService}
                  onEdit={(card) => {
                    setDraftError('');
                    setDraftState({ card: { ...card }, isNew: false });
                  }}
                />
              ))}
            </div>
          </div>
        )) : (
          <div className={styles.blockEmpty}>
            <span>
              {normalizedQuery
                ? `「${title}」中没有匹配“${query}”的卡片`
                : `当前没有${isWidgetBlock ? '绑定 Widget 的组件卡片' : '纯链接快捷入口卡片'}`}
            </span>
            {isOwner && editing && (
              <button
                type="button"
                className={styles.editToolbarBtn}
                onClick={() => openCreateCard(isWidgetBlock ? 'probe' : null)}
              >
                <Plus size={13} aria-hidden="true" />
                新建{isWidgetBlock ? '组件卡片' : '快捷链接'}
              </button>
            )}
          </div>
        )}
      </section>
    );
  };

  const hasVisibleServiceCards = (isWidgetsVisible && totalWidgetCount > 0) || (isLinksVisible && totalLinkCount > 0);
  const lightDismissAttrs = { closedby: 'any' } as Record<string, string>;

  return (
    <div className={styles.page}>
      <InteractiveBackground />
      <div className={styles.workspace}>
        <main className={styles.servicesArea}>
          <div className={styles.servicesToolbar}>
            <div className={styles.toolbarTitle}>
              <HomeOpsLogo size={34} markOnly />
              <h1>服务入口</h1>
            </div>
            <div className={styles.toolbarActions}>
              <ThemeToggle compact />
              <label className={styles.searchField}>
                <Search size={15} aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  data-inset-input
                  data-1p-ignore
                  autoComplete="off"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="查找服务或主机"
                  aria-label="查找服务"
                />
                {query ? (
                  <button
                    type="button"
                    className={styles.searchClear}
                    onClick={() => setQuery('')}
                    aria-label="清空搜索"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                ) : (
                  <kbd>/</kbd>
                )}
              </label>
              <button
                type="button"
                className={styles.toolbarBtn}
                onClick={() => setIsLayoutOpen(true)}
                aria-haspopup="dialog"
                aria-label="布局"
                title="自定义首页区块显隐与排序"
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>布局</span>
              </button>
              {isOwner && (
                <button
                  type="button"
                  className={`${styles.toolbarBtn} ${editing ? styles.toolbarBtnActive : ''}`}
                  aria-label={editing ? '完成' : '编辑'}
                  aria-pressed={editing}
                  onClick={() => {
                    setEditing((current) => !current);
                    setDraftState(null);
                  }}
                >
                  <Pencil size={14} aria-hidden="true" />
                  <span>{editing ? '完成' : '编辑'}</span>
                </button>
              )}
              <button
                type="button"
                className={styles.controlTrigger}
                onClick={() => setIsControlPanelOpen(true)}
                aria-haspopup="dialog"
                aria-label="打开管理面板"
              >
                <PanelRightOpen size={16} aria-hidden="true" />
                <span>管理</span>
              </button>
            </div>
          </div>

          {isOwner && editing && (
            <div className={styles.editToolbar} role="region" aria-label="服务卡片与分组编辑工具条">
              <div className={styles.editToolbarInfo}>
                <strong>卡片编辑模式</strong>
                <span>{saving ? '正在保存到服务端…' : '支持卡片增删改、显隐、同组排序与分组管理'}</span>
              </div>
              <div className={styles.editToolbarActions}>
                <button type="button" className={styles.editToolbarBtn} onClick={() => openCreateCard(null)}>
                  <Plus size={13} aria-hidden="true" />
                  新建卡片
                </button>
                <button type="button" className={styles.editToolbarBtn} onClick={openGroupsManager}>
                  <FolderKanban size={13} aria-hidden="true" />
                  管理分组（{groups.length}）
                </button>
                <button type="button" className={styles.editToolbarBtn} onClick={() => setIsLayoutOpen(true)}>
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  区块排序
                </button>
                <button
                  type="button"
                  className={`${styles.editToolbarBtn} ${styles.editToolbarBtnPrimary}`}
                  onClick={() => setEditing(false)}
                >
                  完成编辑
                </button>
              </div>
            </div>
          )}

          {editError && (
            <p className={`${styles.statusBanner} ${styles.statusBannerError}`} role="alert">
              {editError}
            </p>
          )}
          {layoutError && (
            <p className={`${styles.statusBanner} ${styles.statusBannerError}`} role="alert">
              {layoutError}
            </p>
          )}

          {visibleSections.length === 0 ? (
            <div className={styles.emptyState}>
              <span>所有首页区块均已隐藏，可随时重新开启并调整展示顺序。</span>
              <button type="button" className={styles.editToolbarBtn} onClick={() => setIsLayoutOpen(true)}>
                <SlidersHorizontal size={14} aria-hidden="true" />
                配置首页布局
              </button>
            </div>
          ) : (
            visibleSections.map((section) => {
              if (section.id === 'network') return renderNetworkSection();
              if (section.id === 'widgets') return renderServiceBlock('widgets');
              return renderServiceBlock('links');
            })
          )}

          {normalizedQuery && !hasVisibleServiceCards && !editing && (
            <div className={styles.emptyState}>
              <span>
                没有在已开启区块中匹配到“{query}”的服务
                {hiddenMatchCount > 0 ? `（另有 ${hiddenMatchCount} 项位于已隐藏的区块中）` : ''}
              </span>
              {hiddenMatchCount > 0 && (
                <button type="button" className={styles.editToolbarBtn} onClick={() => setIsLayoutOpen(true)}>
                  <SlidersHorizontal size={14} aria-hidden="true" />
                  调整首页布局
                </button>
              )}
            </div>
          )}
        </main>
      </div>

      {/* 右侧 / 移动端底部独立管理面板抽屉 */}
      <dialog
        ref={controlDialogRef}
        className={styles.controlDialog}
        aria-labelledby={controlTitleId}
        onCancel={(event) => {
          event.preventDefault();
          closeControlPanel();
        }}
        {...lightDismissAttrs}
      >
        <aside className={styles.controlPanel}>
          <header className={styles.controlPanelHead}>
            <div className={styles.controlIdentity}>
              <ShieldCheck size={18} aria-hidden="true" />
              <span>
                <h1 id={controlTitleId}>管理与工具</h1>
              </span>
            </div>
            <button
              type="button"
              className={styles.closeButton}
              onClick={closeControlPanel}
              aria-label="关闭管理面板"
              autoFocus
            >
              <X size={18} aria-hidden="true" />
            </button>
          </header>

          <div className={styles.sessionStrip}>
            <span>
              <small>{isOwner ? 'OWNER' : 'SIGNED IN'}</small>
              <strong>{username}</strong>
            </span>
            <LogoutButton className={styles.drawerLogout} />
          </div>

          <div className={styles.themeStrip}>
            <span>界面主题</span>
            <ThemeToggle variant="segmented" />
          </div>

          <div className={styles.controlPanelBody}>
            <section className={styles.railSection}>
              <div className={styles.railHead}>
                <span>首页个性化</span>
                <small>PREFERENCES</small>
              </div>
              <div className={styles.opsLinks}>
                <button
                  type="button"
                  className={`u5-side-item ${styles.opsLink}`}
                  onClick={() => {
                    closeControlPanel();
                    setIsLayoutOpen(true);
                  }}
                >
                  <SlidersHorizontal size={15} aria-hidden="true" />
                  <span>
                    <strong>首页布局与排序</strong>
                    <small>
                      {isNetdashModuleEnabled
                        ? '显隐并排列网络、测速、组件与快捷链接'
                        : '显隐并排列实时组件与快捷链接'}
                    </small>
                  </span>
                  <ArrowUpRight className={styles.linkArrow} size={13} aria-hidden="true" />
                </button>
                {isOwner && (
                  <button
                    type="button"
                    className={`u5-side-item ${styles.opsLink}`}
                    onClick={() => {
                      closeControlPanel();
                      openGroupsManager();
                    }}
                  >
                    <FolderKanban size={15} aria-hidden="true" />
                    <span>
                      <strong>服务分组管理</strong>
                      <small>调整首页服务分组名称、副标题与顺序</small>
                    </span>
                    <ArrowUpRight className={styles.linkArrow} size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            </section>

            {navGroups.length > 0 ? navGroups.map((group) => (
              <section key={group.id} className={styles.railSection}>
                <div className={styles.railHead}>
                  <span>{group.label}</span>
                </div>
                <div className={styles.opsLinks}>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <Link
                        href={item.href}
                        key={item.href}
                        className={`u5-side-item ${styles.opsLink}`}
                        onClick={closeControlPanel}
                      >
                        <Icon size={15} aria-hidden="true" />
                        <span>
                          <strong>{item.label}</strong>
                        </span>
                        <ArrowUpRight className={styles.linkArrow} size={13} aria-hidden="true" />
                      </Link>
                    );
                  })}
                </div>
              </section>
            )) : (
              <div className={styles.navNotice}>
                {isOwner
                  ? '正在加载管理导航或暂无已启用模块。'
                  : '当前账号仅拥有服务入口浏览与个人首页布局配置权限。'}
              </div>
            )}
          </div>

          <div className={styles.systemFoot}>
            <Cable size={14} aria-hidden="true" />
            <span>
              {widgetsUpdatedAt
                ? `Widget 更新 ${new Date(widgetsUpdatedAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                : isWidgetsVisible
                  ? 'Widget 初始化中'
                  : '实时组件已隐藏'}
            </span>
          </div>
        </aside>
      </dialog>

      {/* 首页区块显隐与排序配置弹窗（用户级服务端持久化） */}
      <dialog
        ref={layoutDialogRef}
        className={styles.modalDialog}
        aria-labelledby={layoutTitleId}
        onCancel={(event) => {
          event.preventDefault();
          closeLayoutDialog();
        }}
        {...lightDismissAttrs}
      >
        <div className={styles.modalCard}>
          <header className={styles.editorHead}>
            <span>
              <small>USER LAYOUT</small>
              <h1 id={layoutTitleId}>首页区块显隐与排序</h1>
            </span>
            <button
              type="button"
              className={styles.closeButton}
              onClick={closeLayoutDialog}
              aria-label="关闭布局配置"
              autoFocus
            >
              <X size={18} aria-hidden="true" />
            </button>
          </header>

          <p className={styles.modalDesc}>
            自由控制各区块的显示状态与上下顺序，支持拖动或使用上下按钮调整，变更自动同步至当前账号的服务端配置。
          </p>

          <div className={styles.layoutList}>
            {configurableSections.map((section, index) => {
              const meta = SECTION_META[section.id];
              const SectionIcon = section.id === 'network'
                ? Activity
                : section.id === 'widgets' ? LayoutGrid : Link2;
              return (
                <div
                  key={section.id}
                  className={styles.layoutRow}
                  data-hidden={!section.visible}
                  data-drag-over={dragOverSection === section.id}
                  draggable
                  onDragStart={() => setDraggingSection(section.id)}
                  onDragOver={(event) => {
                    event.preventDefault();
                    if (draggingSection && draggingSection !== section.id) {
                      setDragOverSection(section.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverSection === section.id) setDragOverSection(null);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (draggingSection) dropLayoutSection(draggingSection, section.id);
                    setDraggingSection(null);
                    setDragOverSection(null);
                  }}
                  onDragEnd={() => {
                    setDraggingSection(null);
                    setDragOverSection(null);
                  }}
                >
                  <span className={styles.dragGrip} aria-hidden="true" title="拖动调整顺序">
                    <GripVertical size={15} />
                  </span>
                  <SectionIcon size={16} aria-hidden="true" />
                  <div className={styles.layoutRowInfo}>
                    <strong>{meta.label}</strong>
                    <small>{meta.description}</small>
                  </div>
                  <div className={styles.layoutRowControls}>
                    <button
                      type="button"
                      className={styles.iconControlBtn}
                      disabled={index === 0 || layoutSaving}
                      onClick={() => moveLayoutSection(section.id, 'up')}
                      aria-label={`上移${meta.label}`}
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={styles.iconControlBtn}
                      disabled={index === configurableSections.length - 1 || layoutSaving}
                      onClick={() => moveLayoutSection(section.id, 'down')}
                      aria-label={`下移${meta.label}`}
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={styles.visibilityPill}
                      aria-pressed={section.visible}
                      disabled={layoutSaving}
                      onClick={() => toggleLayoutSection(section.id)}
                    >
                      {section.visible ? <Eye size={12} aria-hidden="true" /> : <EyeOff size={12} aria-hidden="true" />}
                      {section.visible ? '显示' : '隐藏'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {layoutError && (
            <p className={`${styles.statusBanner} ${styles.statusBannerError}`} role="alert">
              {layoutError}
            </p>
          )}

          <div className={styles.editorActions}>
            <button
              type="button"
              className={styles.actionPushLeft}
              disabled={layoutSaving}
              onClick={() => void persistLayout(DEFAULT_LAYOUT)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              恢复默认
            </button>
            {layoutSaving && <span className={styles.modalDesc}>保存中…</span>}
            <button type="button" className={styles.btnPrimary} onClick={closeLayoutDialog}>
              完成
            </button>
          </div>
        </div>
      </dialog>

      {/* 服务卡片新建 / 配置弹窗（仅 Owner） */}
      <dialog
        ref={editorDialogRef}
        className={styles.modalDialog}
        aria-labelledby={editorTitleId}
        onCancel={(event) => {
          event.preventDefault();
          closeEditorDialog();
        }}
      >
        {draftState && (
          <div className={styles.modalCard}>
            <header className={styles.editorHead}>
              <span>
                <small>{draftState.isNew ? 'NEW SERVICE' : 'EDIT SERVICE'}</small>
                <h1 id={editorTitleId}>
                  {draftState.isNew ? '新建服务卡片' : `编辑 ${draftState.card.name || '服务'}`}
                </h1>
              </span>
              <button type="button" className={styles.closeButton} onClick={closeEditorDialog} aria-label="关闭服务配置">
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            <form
              className={styles.editorForm}
              onSubmit={(event) => {
                event.preventDefault();
                saveDraft();
              }}
            >
              <div className={styles.formRow2}>
                <label>
                  名称
                  <input
                    value={draftState.card.name}
                    placeholder="如 AI 大盘 / 网络测速"
                    onChange={(event) => setDraftState({
                      ...draftState,
                      card: { ...draftState.card, name: event.target.value },
                    })}
                    autoFocus
                  />
                </label>
                <label>
                  主机标签
                  <input
                    value={draftState.card.host ?? ''}
                    placeholder="如 飞牛NAS / 192.0.2.18 / 内置"
                    onChange={(event) => setDraftState({
                      ...draftState,
                      card: { ...draftState.card, host: event.target.value },
                    })}
                  />
                </label>
              </div>

              <label>
                说明
                <input
                  value={draftState.card.description}
                  placeholder="简短用途说明"
                  onChange={(event) => setDraftState({
                    ...draftState,
                    card: { ...draftState.card, description: event.target.value },
                  })}
                />
              </label>

              <label>
                地址（支持站内 / 路径或 http(s)://）
                <input
                  value={draftState.card.href}
                  placeholder="/admin/netdash/v2/speed 或 https://example.com"
                  inputMode="url"
                  onChange={(event) => setDraftState({
                    ...draftState,
                    card: { ...draftState.card, href: event.target.value },
                  })}
                />
              </label>

              <div className={styles.formRow2}>
                <label>
                  分组
                  <select
                    value={draftState.card.group}
                    onChange={(event) => setDraftState({
                      ...draftState,
                      card: { ...draftState.card, group: event.target.value },
                    })}
                  >
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>{group.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  强调色
                  <select
                    value={draftState.card.accent}
                    onChange={(event) => setDraftState({
                      ...draftState,
                      card: { ...draftState.card, accent: event.target.value as HomeServiceAccent },
                    })}
                  >
                    {ACCENT_OPTIONS.map((accent) => (
                      <option key={accent.id} value={accent.id}>{accent.label}</option>
                    ))}
                  </select>
                </label>
              </div>

              <div className={styles.formRow2}>
                <label>
                  实时组件 Widget
                  <select
                    value={draftState.card.widgetId ?? ''}
                    onChange={(event) => setDraftState({
                      ...draftState,
                      card: {
                        ...draftState.card,
                        widgetId: event.target.value ? (event.target.value as HomeWidgetId) : null,
                      },
                    })}
                  >
                    <option value="">无（纯快捷链接）</option>
                    {widgetOptions.map((widget) => (
                      <option key={widget.id} value={widget.id}>{widget.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  图标处理
                  <select
                    value={draftState.card.iconTreatment}
                    onChange={(event) => setDraftState({
                      ...draftState,
                      card: {
                        ...draftState.card,
                        iconTreatment: event.target.value === 'invert' ? 'invert' : 'normal',
                      },
                    })}
                  >
                    <option value="normal">正常</option>
                    <option value="invert">反色</option>
                  </select>
                </label>
              </div>

              <label>
                探活路径（仅 probe 组件需要）
                <input
                  value={draftState.card.probePath ?? ''}
                  placeholder="/health，留空时探活 Widget 默认使用 /health"
                  onChange={(event) => setDraftState({
                    ...draftState,
                    card: { ...draftState.card, probePath: event.target.value },
                  })}
                />
              </label>

              <label>
                自定义图标地址
                <input
                  value={draftState.card.iconUrl}
                  placeholder="留空使用内置图标"
                  onChange={(event) => setDraftState({
                    ...draftState,
                    card: { ...draftState.card, iconUrl: event.target.value },
                  })}
                />
              </label>

              <label className={styles.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={draftState.card.enabled}
                  onChange={(event) => setDraftState({
                    ...draftState,
                    card: { ...draftState.card, enabled: event.target.checked },
                  })}
                />
                在首页展示此卡片
              </label>

              {draftError && (
                <p className={`${styles.statusBanner} ${styles.statusBannerError}`} role="alert">
                  {draftError}
                </p>
              )}

              <div className={styles.editorActions}>
                <button type="button" onClick={closeEditorDialog}>取消</button>
                <button type="submit" disabled={saving}>
                  {draftState.isNew ? '添加卡片' : '保存修改'}
                </button>
              </div>
            </form>
          </div>
        )}
      </dialog>

      {/* 服务分组管理弹窗（仅 Owner） */}
      <dialog
        ref={groupsDialogRef}
        className={styles.modalDialog}
        aria-labelledby={groupsTitleId}
        onCancel={(event) => {
          event.preventDefault();
          closeGroupsDialog();
        }}
      >
        <div className={`${styles.modalCard} ${styles.modalCardWide}`}>
          <header className={styles.editorHead}>
            <span>
              <small>SERVICE GROUPS</small>
              <h1 id={groupsTitleId}>管理首页服务分组</h1>
            </span>
            <button type="button" className={styles.closeButton} onClick={closeGroupsDialog} aria-label="关闭分组管理">
              <X size={18} aria-hidden="true" />
            </button>
          </header>

          <p className={styles.modalDesc}>
            调整分组名称、英文副标题与排序；仍包含服务卡片的分组需先移出卡片后才能删除。
          </p>

          <div className={styles.groupManagerList}>
            {groupDrafts.map((group, index) => {
              const cardCount = services.filter((card) => card.group === group.id).length;
              return (
                <div key={group.id} className={styles.groupManagerRow}>
                  <div className={styles.groupFields}>
                    <input
                      value={group.label}
                      maxLength={20}
                      placeholder="分组名称"
                      aria-label={`第 ${index + 1} 个分组名称`}
                      onChange={(event) => setGroupDrafts((current) => current.map((item, i) => (
                        i === index ? { ...item, label: event.target.value } : item
                      )))}
                    />
                    <input
                      value={group.short}
                      maxLength={40}
                      placeholder="英文副标题（选填）"
                      aria-label={`第 ${index + 1} 个分组副标题`}
                      onChange={(event) => setGroupDrafts((current) => current.map((item, i) => (
                        i === index ? { ...item, short: event.target.value } : item
                      )))}
                    />
                    <span className={styles.groupCountTag}>{cardCount} 张卡</span>
                  </div>
                  <div className={styles.layoutRowControls}>
                    <button
                      type="button"
                      className={styles.iconControlBtn}
                      disabled={index === 0 || groupsSaving}
                      aria-label={`上移分组 ${group.label}`}
                      onClick={() => setGroupDrafts((current) => {
                        const next = [...current];
                        [next[index - 1], next[index]] = [next[index], next[index - 1]];
                        return next;
                      })}
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={styles.iconControlBtn}
                      disabled={index === groupDrafts.length - 1 || groupsSaving}
                      aria-label={`下移分组 ${group.label}`}
                      onClick={() => setGroupDrafts((current) => {
                        const next = [...current];
                        [next[index + 1], next[index]] = [next[index], next[index + 1]];
                        return next;
                      })}
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={`${styles.iconControlBtn} ${styles.iconControlBtnDanger}`}
                      disabled={cardCount > 0 || groupDrafts.length <= 1 || groupsSaving}
                      title={cardCount > 0 ? `该分组下还有 ${cardCount} 张卡片，无法删除` : '删除空分组'}
                      aria-label={`删除分组 ${group.label}`}
                      onClick={() => setGroupDrafts((current) => current.filter((_, i) => i !== index))}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {groupsError && (
            <p className={`${styles.statusBanner} ${styles.statusBannerError}`} role="alert">
              {groupsError}
            </p>
          )}

          <div className={styles.editorActions}>
            <button
              type="button"
              className={styles.actionPushLeft}
              disabled={groupsSaving || groupDrafts.length >= 24}
              onClick={() => setGroupDrafts((current) => [
                ...current,
                { id: `group-${Date.now().toString(36)}`, label: '', short: '' },
              ])}
            >
              <Plus size={13} aria-hidden="true" />
              新增分组
            </button>
            <button type="button" onClick={closeGroupsDialog} disabled={groupsSaving}>
              取消
            </button>
            <button
              type="button"
              className={styles.btnPrimary}
              disabled={groupsSaving}
              onClick={() => void saveGroups()}
            >
              {groupsSaving ? '保存中…' : '保存分组'}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
