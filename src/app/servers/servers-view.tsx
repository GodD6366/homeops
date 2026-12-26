'use client';

import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { isHttpUrl, isValidServiceHref } from '@/app/utils/home-service-href';
import styles from '@/app/servers/servers-view.module.css';
import type {
  HomeServiceAccent,
  HomeServiceCard,
  HomeServiceGroupOption,
  HomeServiceStatus,
  HomeWidgetOption,
} from '@/app/types/home-service.type';

type ManagedCard = HomeServiceCard & { builtIn: boolean };

interface PersistOptions {
  closeEditor?: boolean;
  /** 保存失败时恢复到操作前的快照，避免本地状态与服务端分叉。 */
  rollback?: ManagedCard[];
  /** 弹窗内触发保存时，错误要显示在弹窗里（页面顶部的 toast 会被模态层挡住）。 */
  errorInEditor?: boolean;
}

interface ServersViewProps {
  initialServices: HomeServiceCard[];
  builtInIds: string[];
  initialGroups: HomeServiceGroupOption[];
  /** 从 /servers?groups=1 进入时自动打开分组编辑弹窗。 */
  initialOpenGroups?: boolean;
  widgets: HomeWidgetOption[];
  canEdit: boolean;
}

const MAX_GROUPS = 24;

interface ServicesApiResponse {
  data?: { cards: ManagedCard[]; groups: HomeServiceGroupOption[]; widgets: HomeWidgetOption[] };
  error?: { message?: string };
}

const ACCENTS: Array<{ id: HomeServiceAccent; label: string }> = [
  { id: 'cyan', label: '蓝色' },
  { id: 'green', label: '绿色' },
  { id: 'amber', label: '琥珀' },
  { id: 'pink', label: '洋红' },
  { id: 'violet', label: '紫色' },
];

const HOST_PRIORITY = ['内置', '公网', 'SaaS'];
const UNKNOWN_HOST = '未标注主机';
const MAX_SAFE_IP = Number.MAX_SAFE_INTEGER;

/** 把自由文本主机名拆成「名字 + IP」，让 "软路由 192.0.2.4" 之类的值能按机器排序而不是按字符串排序。 */
function parseHost(raw: string): { name: string; address: string } {
  const value = raw.trim();
  const matched = /^(.*?)\s*(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (!matched) return { name: value, address: '' };
  return { name: matched[1].trim() || matched[2], address: matched[2] };
}

function ipValue(address: string): number {
  return address.split('.').reduce((total, part) => total * 256 + Number(part), 0);
}

function hostSortKey(raw: string) {
  const value = raw.trim() || UNKNOWN_HOST;
  if (value === UNKNOWN_HOST) return { group: 3, rank: 0, ip: MAX_SAFE_IP, name: '' };
  const { name, address } = parseHost(value);
  const rank = HOST_PRIORITY.indexOf(name);
  if (rank !== -1) return { group: 0, rank, ip: address ? ipValue(address) : MAX_SAFE_IP, name };
  if (address) return { group: 1, rank: 0, ip: ipValue(address), name };
  return { group: 2, rank: 0, ip: MAX_SAFE_IP, name };
}

/** 主机排序：已知主机按约定顺序 → 其余 IP 主机按数值 → 其余命名主机按字母 → 未标注主机收尾。 */
function compareHosts(left: string, right: string): number {
  const a = hostSortKey(left);
  const b = hostSortKey(right);
  return a.group - b.group
    || a.rank - b.rank
    || a.ip - b.ip
    || a.name.localeCompare(b.name)
    || left.localeCompare(right);
}

function emptyDraft(group: string): ManagedCard {
  return {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: '',
    description: '',
    href: '',
    group,
    accent: 'cyan',
    enabled: true,
    tier: 'secondary',
    host: '',
    deploy: '',
    probePath: '',
    iconUrl: '',
    iconTreatment: 'normal',
    widgetId: null,
    builtIn: false,
  };
}

/** 把 fetch/未知错误收敛成能直接展示的中文文案，避免把 "Failed to fetch" 冒给用户。 */
function readableError(error: unknown, fallback = '保存失败，请检查网络后重试'): string {
  if (!(error instanceof Error)) return fallback;
  const text = error.message.trim();
  if (!text || /failed to fetch|networkerror|load failed/i.test(text)) return fallback;
  return text;
}

export default function ServersView({
  initialServices,
  builtInIds,
  initialGroups,
  initialOpenGroups = false,
  widgets,
  canEdit,
}: ServersViewProps) {
  const builtInSet = useMemo(() => new Set(builtInIds), [builtInIds]);
  const [services, setServices] = useState<ManagedCard[]>(() => initialServices.map((card) => ({
    ...card,
    builtIn: builtInSet.has(card.id),
  })));
  const [groups, setGroups] = useState<HomeServiceGroupOption[]>(() => initialGroups.map((group) => ({ ...group })));
  const [groupDraft, setGroupDraft] = useState<HomeServiceGroupOption[] | null>(() =>
    initialOpenGroups && canEdit ? initialGroups.map((group) => ({ ...group })) : null,
  );
  const [groupError, setGroupError] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, HomeServiceStatus>>({});
  const [statusError, setStatusError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ManagedCard | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hostFilter, setHostFilter] = useState('all');
  const [showFilter, setShowFilter] = useState<'all' | 'shown' | 'hidden'>('all');
  const editorDialogRef = useRef<HTMLDialogElement>(null);
  const groupDialogRef = useRef<HTMLDialogElement>(null);

  const probeStatuses = useCallback(async () => {
    setIsProbing(true);
    try {
      const response = await fetch('/api/home/status', { cache: 'no-store' });
      const result = await response.json() as { data?: { statuses: HomeServiceStatus[] } };
      if (!response.ok || !result.data) throw new Error('探活失败');
      setStatuses(Object.fromEntries(result.data.statuses.map((item) => [item.id, item])));
      setStatusError(null);
    } catch {
      setStatuses({});
      setStatusError('探活请求失败，当前状态可能不准确');
    } finally {
      setIsProbing(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void probeStatuses(), 0);
    const interval = window.setInterval(() => void probeStatuses(), 60_000);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [probeStatuses]);

  // 编辑一律用模态框，避免长列表下滚回顶部。
  useEffect(() => {
    const dialog = editorDialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [draft]);

  useEffect(() => {
    const dialog = groupDialogRef.current;
    if (groupDraft && dialog && !dialog.open) dialog.showModal();
  }, [groupDraft]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), 3_000);
    return () => window.clearTimeout(timer);
  }, [message]);

  function openEditor(next: ManagedCard) {
    setEditorError(null);
    setDraft(next);
  }

  function closeEditor() {
    setEditorError(null);
    setDraft(null);
  }

  function openGroupManager() {
    setGroupError(null);
    setGroupDraft(groups.map((group) => ({ ...group })));
  }

  function closeGroupManager() {
    setGroupError(null);
    setGroupDraft(null);
  }

  function updateGroupDraft(index: number, patch: Partial<HomeServiceGroupOption>) {
    setGroupDraft((current) => current?.map((group, i) => i === index ? { ...group, ...patch } : group) ?? null);
  }

  function moveGroupDraft(index: number, delta: number) {
    setGroupDraft((current) => {
      if (!current) return null;
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function addGroupDraft() {
    if (!groupDraft) return;
    if (groupDraft.length >= MAX_GROUPS) {
      setGroupError(`分组不能超过 ${MAX_GROUPS} 个`);
      return;
    }
    setGroupError(null);
    setGroupDraft([
      ...groupDraft,
      { id: `group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, label: '', short: '' },
    ]);
  }

  function removeGroupDraft(index: number) {
    if (!groupDraft) return;
    const group = groupDraft[index];
    const count = services.filter((card) => card.group === group.id).length;
    if (count > 0) {
      setGroupError(`「${group.label || '未命名分组'}」下还有 ${count} 个服务，请先把它们移到其他分组`);
      return;
    }
    if (groupDraft.length <= 1) {
      setGroupError('至少保留一个分组');
      return;
    }
    setGroupError(null);
    setGroupDraft(groupDraft.filter((_, position) => position !== index));
  }

  async function saveGroups() {
    if (!groupDraft) return;
    const next = groupDraft.map((group) => ({ ...group, label: group.label.trim(), short: group.short.trim() }));
    if (next.length === 0) {
      setGroupError('至少保留一个分组');
      return;
    }
    if (next.some((group) => !group.label)) {
      setGroupError('分组名称不能为空');
      return;
    }
    setIsSaving(true);
    setGroupError(null);
    try {
      const response = await fetch('/api/v1/admin/home/groups', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: next }),
      });
      const result = await response.json() as { data?: { groups: HomeServiceGroupOption[] }; error?: { message?: string } };
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? '保存分组失败');
      setGroups(result.data.groups);
      setGroupDraft(null);
      setMessage({ type: 'success', text: '首页分组已保存' });
    } catch (error) {
      setGroupError(readableError(error, '保存分组失败，请稍后重试'));
    } finally {
      setIsSaving(false);
    }
  }

  async function persist(next: ManagedCard[], successMessage: string, options: PersistOptions = {}): Promise<boolean> {
    if (!canEdit) return false;
    setIsSaving(true);
    setMessage(null);
    try {
      const response = await fetch('/api/v1/admin/home/services', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cards: next }),
      });
      const result = await response.json() as ServicesApiResponse;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? '保存失败');
      setServices(result.data.cards);
      setMessage({ type: 'success', text: successMessage });
      if (options.closeEditor) closeEditor();
      return true;
    } catch (error) {
      if (options.rollback) setServices(options.rollback);
      const text = readableError(error);
      if (options.errorInEditor) setEditorError(text);
      else setMessage({ type: 'error', text });
      return false;
    } finally {
      setIsSaving(false);
    }
  }

  function toggleShown(card: ManagedCard) {
    if (!canEdit || isSaving) return;
    const previous = services;
    const next = services.map((item) => item.id === card.id ? { ...item, enabled: !item.enabled } : item);
    setServices(next);
    void persist(next, `${card.name} 已${card.enabled ? '从首页撤下' : '放到首页'}`, { rollback: previous });
  }

  async function saveDraft() {
    if (!draft) return;
    setEditorError(null);
    if (!draft.name.trim()) {
      setEditorError('请输入服务名称');
      return;
    }
    if (!isValidServiceHref(draft.href)) {
      setEditorError('请输入 HTTP(S) 地址或以 / 开头的站内路径');
      return;
    }
    if (draft.iconUrl.trim() && !isHttpUrl(draft.iconUrl)) {
      setEditorError('图标地址必须是有效的 HTTP(S) 地址');
      return;
    }
    const exists = services.some((card) => card.id === draft.id);
    const next = exists
      ? services.map((card) => card.id === draft.id ? draft : card)
      : [...services, draft];
    await persist(next, `${draft.name} 已保存`, { closeEditor: true, errorInEditor: true });
  }

  function deleteCard(card: ManagedCard) {
    if (card.builtIn || !canEdit || isSaving) return;
    if (!window.confirm(`删除服务「${card.name}」？`)) return;
    const previous = services;
    const next = services.filter((item) => item.id !== card.id);
    setServices(next);
    void persist(next, `${card.name} 已删除`, { rollback: previous, closeEditor: card.id === draft?.id });
  }

  const hosts = useMemo(() => {
    const seen = new Set<string>();
    for (const card of services) seen.add(card.host?.trim() || UNKNOWN_HOST);
    return [...seen].sort(compareHosts);
  }, [services]);

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = services.filter((card) => {
    if (showFilter === 'shown' && !card.enabled) return false;
    if (showFilter === 'hidden' && card.enabled) return false;
    if (hostFilter !== 'all' && (card.host?.trim() || UNKNOWN_HOST) !== hostFilter) return false;
    if (!normalizedQuery) return true;
    return `${card.name} ${card.description} ${card.href} ${card.host ?? ''}`.toLowerCase().includes(normalizedQuery);
  });

  const shownCount = services.filter((card) => card.enabled).length;
  const probeTargets = services.filter((card) => card.probePath);
  const probeCount = probeTargets.length;
  const unprobedCount = services.length - probeCount;
  const onlineCount = probeTargets.filter((card) => statuses[card.id]?.ok).length;
  const offlineCount = probeTargets.filter((card) => statuses[card.id] && !statuses[card.id].ok).length;
  const hostCount = hosts.filter((host) => host !== UNKNOWN_HOST).length;
  const visibleHosts = hosts.filter((host) => filtered.some((card) => (card.host?.trim() || UNKNOWN_HOST) === host));

  return (
    <div className={styles.page}>
      <section className={styles.summary} aria-label="服务概览">
        <div className={`u5-tile-soft ${styles.stat}`}>
          <span>服务总数</span>
          <strong className="u5-mono">{services.length}</strong>
        </div>
        <div className={`u5-tile-soft ${styles.stat}`}>
          <span>首页展示</span>
          <strong className={`u5-mono ${styles.statBlue}`}>{shownCount}</strong>
        </div>
        <div className={`u5-tile-soft ${styles.stat}`} title={`${probeCount} 个服务配置了探活路径`}>
          <span>在线</span>
          <strong className={`u5-mono ${styles.statOk}`}>
            {onlineCount}<small> / {probeCount}</small>
          </strong>
        </div>
        <div className={`u5-tile-soft ${styles.stat}`} title="没有配置探活路径、因此不会探测的服务">
          <span>未探活</span>
          <strong className={`u5-mono ${styles.statMuted}`}>{unprobedCount}</strong>
        </div>
        <div className={`u5-tile-soft ${styles.stat}`} title="不含“未标注主机”">
          <span>主机</span>
          <strong className="u5-mono">{hostCount}</strong>
        </div>
      </section>

      {message && (
        <div className={`u5-alert ${message.type === 'success' ? 'u5-alert-ok' : 'u5-alert-bad'}`} role="status">
          {message.text}
        </div>
      )}

      <section className={styles.toolbar} aria-label="筛选与操作">
        <label className={`u5-search ${styles.searchBox}`}>
          <Search size={14} aria-hidden="true" />
          <input
            data-inset-input
            data-1p-ignore
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索服务、地址或主机"
            aria-label="搜索服务"
          />
          {query && (
            <button type="button" className={styles.searchClear} onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={13} />
            </button>
          )}
        </label>

        <div className="u5-capsule-seg" role="group" aria-label="首页可见性筛选">
          {(['all', 'shown', 'hidden'] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={showFilter === item}
              className={showFilter === item ? 'on' : undefined}
              onClick={() => setShowFilter(item)}
            >
              {item === 'all' ? '全部' : item === 'shown' ? '展示中' : '已隐藏'}
            </button>
          ))}
        </div>

        <div className={styles.toolbarActions}>
          {canEdit && (
            <button type="button" className="u5-btn u5-btn-secondary" onClick={openGroupManager}>
              <Settings2 size={13} aria-hidden="true" />
              分组管理
            </button>
          )}
          <button
            type="button"
            className="u5-btn u5-btn-secondary"
            onClick={() => void probeStatuses()}
            disabled={isProbing}
          >
            <RefreshCw size={13} className={isProbing ? styles.spinning : undefined} aria-hidden="true" />
            {isProbing ? '探测中' : '刷新'}
          </button>
          {canEdit && (
            <button
              type="button"
              className="u5-btn u5-btn-primary"
              onClick={() => openEditor(emptyDraft(groups[0]?.id ?? ''))}
            >
              <Plus size={14} aria-hidden="true" />
              新增入口
            </button>
          )}
        </div>
      </section>

      <section className={`u5-panel ${styles.groupsPanel}`} aria-label="首页分组">
        <div className={styles.groupsHead}>
          <div className={styles.groupsHeadTitle}>
            <h2 className="u5-sec-title">首页分组</h2>
            <span className={`u5-badge u5-mono ${styles.badgeMuted}`}>{groups.length} 组</span>
          </div>
          {canEdit && (
            <button type="button" className="u5-btn u5-btn-ghost" onClick={openGroupManager}>
              <Pencil size={12} aria-hidden="true" />
              编辑分组
            </button>
          )}
        </div>
        <div className={styles.groupGrid}>
          {groups.map((group) => {
            const groupServices = services.filter((card) => card.group === group.id);
            const shownInGroup = groupServices.filter((card) => card.enabled).length;
            return (
              <div key={group.id} className={`u5-tile-soft ${styles.groupCard}`}>
                {canEdit ? (
                  <button
                    type="button"
                    className={styles.groupCardTitle}
                    onClick={openGroupManager}
                    aria-label={`编辑分组 ${group.label}`}
                    title="编辑首页分组"
                  >
                    <strong>{group.label}</strong>
                    {group.short && <small>{group.short}</small>}
                    <Pencil size={11} className={styles.groupCardEditIcon} aria-hidden="true" />
                  </button>
                ) : (
                  <div className={styles.groupCardTitle}>
                    <strong>{group.label}</strong>
                    {group.short && <small>{group.short}</small>}
                  </div>
                )}
                <span className={`u5-mono ${styles.groupCardMeta}`}>
                  {shownInGroup} / {groupServices.length} 在首页
                </span>
                {canEdit && (
                  <button
                    type="button"
                    className={`u5-btn u5-btn-ghost u5-btn-icon ${styles.groupCardAdd}`}
                    onClick={() => openEditor(emptyDraft(group.id))}
                    aria-label={`在 ${group.label} 新建服务`}
                    title={`在 ${group.label} 新建服务`}
                  >
                    <Plus size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <div className={styles.filterBar}>
        <div className={`u5-capsule-seg ${styles.hostSeg}`} role="group" aria-label="按主机筛选">
          <button
            type="button"
            aria-pressed={hostFilter === 'all'}
            className={hostFilter === 'all' ? 'on' : undefined}
            onClick={() => setHostFilter('all')}
          >
            全部主机
          </button>
          {hosts.map((host) => (
            <button
              key={host}
              type="button"
              aria-pressed={hostFilter === host}
              className={hostFilter === host ? 'on' : undefined}
              onClick={() => setHostFilter(host)}
            >
              {host}
              <span className={`u5-mono ${styles.hostSegCount}`}>
                {services.filter((card) => (card.host?.trim() || UNKNOWN_HOST) === host).length}
              </span>
            </button>
          ))}
        </div>

        <div className={styles.legend} aria-label="服务状态图例">
          <span><i className={`${styles.legendDot} ${styles.dotUp}`} aria-hidden="true" />在线 {onlineCount}</span>
          <span><i className={`${styles.legendDot} ${styles.dotDown}`} aria-hidden="true" />不可用 {offlineCount}</span>
          <span><i className={`${styles.legendDot} ${styles.dotIdle}`} aria-hidden="true" />未探活 {unprobedCount}</span>
          {statusError
            ? <span className={styles.legendError} role="alert">{statusError}</span>
            : <span>仅配置了探活路径的服务参与探测</span>}
        </div>
      </div>

      {visibleHosts.map((host) => {
        const hostServices = filtered.filter((card) => (card.host?.trim() || UNKNOWN_HOST) === host);
        const shownInHost = hostServices.filter((card) => card.enabled).length;
        return (
          <section key={host} className={`u5-panel ${styles.hostSection}`}>
            <header className={styles.hostHead}>
              <div className={styles.hostTitle}>
                <strong className="u5-sec-title">{host}</strong>
                <span className={`u5-mono ${styles.hostMeta}`}>{shownInHost} / {hostServices.length} 在首页</span>
              </div>
              <div className={styles.hostMeter} aria-hidden="true">
                <i style={{ width: `${hostServices.length ? Math.round((shownInHost / hostServices.length) * 100) : 0}%` }} />
              </div>
            </header>
            <div className={styles.rows}>
              {hostServices.map((card) => {
                const status = statuses[card.id];
                return (
                  <article key={card.id} className={styles.row}>
                    <span
                      className={`${styles.dot} ${status ? (status.ok ? styles.dotUp : styles.dotDown) : styles.dotIdle}`}
                      role="img"
                      aria-label={status ? (status.ok ? '在线' : '不可用') : (card.probePath ? '尚未返回探活结果' : '未配置探活')}
                      title={status
                        ? (status.ok ? `可访问${status.latencyMs == null ? '' : `，${status.latencyMs}ms`}` : '不可访问')
                        : (card.probePath ? '尚未返回探活结果' : '未配置探活路径')}
                    />
                    <div className={styles.rowMain}>
                      <div className={styles.rowName}>
                        <strong>{card.name}</strong>
                        {card.deploy && <span className={`u5-badge ${styles.badgeInfo}`}>{card.deploy}</span>}
                        {card.probePath && <span className={`u5-badge u5-mono ${styles.badgeMuted}`}>{card.probePath}</span>}
                      </div>
                    </div>
                    <div className={styles.rowMeta}>
                      <a href={card.href} target="_blank" rel="noreferrer" title={card.href}>
                        {card.href}
                        <ExternalLink size={10} aria-hidden="true" />
                      </a>
                      {card.description && <small title={card.description}>{card.description}</small>}
                    </div>
                    <div className={styles.rowActions}>
                      <button
                        type="button"
                        className={`u5-btn ${card.enabled ? styles.shownButton : 'u5-btn-secondary'}`}
                        disabled={!canEdit || isSaving}
                        onClick={() => toggleShown(card)}
                        title={card.enabled ? '从首页撤下' : '放到首页'}
                      >
                        {card.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                        <span>{card.enabled ? '展示中' : '已隐藏'}</span>
                      </button>
                      <button
                        type="button"
                        className="u5-btn u5-btn-ghost u5-btn-icon"
                        disabled={!canEdit || isSaving}
                        onClick={() => openEditor({ ...card })}
                        aria-label={`编辑 ${card.name}`}
                      >
                        <Pencil size={13} />
                      </button>
                      {!card.builtIn && (
                        <button
                          type="button"
                          className={`u5-btn u5-btn-ghost u5-btn-icon ${styles.deleteBtn}`}
                          disabled={!canEdit || isSaving}
                          onClick={() => deleteCard(card)}
                          aria-label={`删除 ${card.name}`}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}

      {filtered.length === 0 && (
        <div className={`u5-panel ${styles.empty}`}>没有匹配的服务，换个关键词或主机试试。</div>
      )}

      {groupDraft && (
        <dialog
          ref={groupDialogRef}
          className={styles.dialog}
          aria-labelledby="servers-groups-title"
          onClose={closeGroupManager}
          onClick={(event) => {
            if (event.target === event.currentTarget) closeGroupManager();
          }}
        >
          <form className={styles.editor} onSubmit={(event) => { event.preventDefault(); void saveGroups(); }}>
            <header className={styles.editorHead}>
              <strong id="servers-groups-title" className={styles.editorHeadTitle}>管理首页分组</strong>
              <button type="button" className="u5-close" onClick={closeGroupManager} aria-label="关闭">
                <X size={15} />
              </button>
            </header>

            <div className={styles.editorBody}>
              <p className={styles.groupHelp}>
                首页按这里的顺序展示分组；没有服务的分组不会出现在首页。删除分组前需要先把里面的服务移走。
              </p>
              <div className={styles.groupRows}>
                {groupDraft.map((group, index) => {
                  const count = services.filter((card) => card.group === group.id).length;
                  return (
                    <div key={group.id} className={`u5-tile-soft ${styles.groupRow}`}>
                      <div className={styles.groupRowFields}>
                        <input
                          className="u5-input"
                          maxLength={20}
                          value={group.label}
                          placeholder="分组名称（必填）"
                          aria-label={`第 ${index + 1} 个分组名称`}
                          onChange={(event) => updateGroupDraft(index, { label: event.target.value })}
                        />
                        <input
                          className="u5-input"
                          maxLength={40}
                          value={group.short}
                          placeholder="英文副标题（可选）"
                          aria-label={`第 ${index + 1} 个分组副标题`}
                          onChange={(event) => updateGroupDraft(index, { short: event.target.value })}
                        />
                      </div>
                      <span className={`u5-mono ${styles.groupRowCount}`}>{count} 个服务</span>
                      <div className={styles.groupRowActions}>
                        <button
                          type="button"
                          className="u5-btn u5-btn-ghost u5-btn-icon"
                          onClick={() => moveGroupDraft(index, -1)}
                          disabled={index === 0}
                          aria-label="上移分组"
                        >
                          <ChevronUp size={13} />
                        </button>
                        <button
                          type="button"
                          className="u5-btn u5-btn-ghost u5-btn-icon"
                          onClick={() => moveGroupDraft(index, 1)}
                          disabled={index === groupDraft.length - 1}
                          aria-label="下移分组"
                        >
                          <ChevronDown size={13} />
                        </button>
                        <button
                          type="button"
                          className={`u5-btn u5-btn-ghost u5-btn-icon ${styles.deleteBtn}`}
                          onClick={() => removeGroupDraft(index)}
                          disabled={count > 0 || groupDraft.length <= 1}
                          aria-label="删除分组"
                          title={count > 0 ? `还有 ${count} 个服务，先移出后再删除` : '删除分组'}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div>
                <button
                  type="button"
                  className="u5-btn u5-btn-secondary"
                  onClick={addGroupDraft}
                  disabled={groupDraft.length >= MAX_GROUPS}
                >
                  <Plus size={13} aria-hidden="true" />
                  新建分组
                </button>
              </div>
              {groupError && <div className="u5-alert u5-alert-bad" role="alert">{groupError}</div>}
            </div>

            <footer className={styles.editorFooter}>
              <button type="button" className="u5-btn u5-btn-ghost" onClick={closeGroupManager}>取消</button>
              <button type="submit" className="u5-btn u5-btn-primary" disabled={isSaving}>
                {isSaving ? '保存中…' : '保存分组'}
              </button>
            </footer>
          </form>
        </dialog>
      )}

      {draft && (
        <dialog
          ref={editorDialogRef}
          className={styles.dialog}
          aria-labelledby="servers-editor-title"
          onClose={closeEditor}
          onClick={(event) => {
            if (event.target === event.currentTarget) closeEditor();
          }}
        >
          <form className={styles.editor} onSubmit={(event) => { event.preventDefault(); void saveDraft(); }}>
            <header className={styles.editorHead}>
              <strong id="servers-editor-title" className={styles.editorHeadTitle}>
                {services.some((card) => card.id === draft.id) ? draft.name || '编辑服务' : '新增服务入口'}
              </strong>
              <button type="button" className="u5-close" onClick={closeEditor} aria-label="关闭">
                <X size={15} />
              </button>
            </header>

            <div className={styles.editorBody}>
              <div className={styles.editorGrid}>
                <label>
                  <span>名称</span>
                  <input
                    className="u5-input"
                    required
                    maxLength={60}
                    value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  />
                </label>
                <label>
                  <span>服务地址</span>
                  <input
                    className="u5-input"
                    required
                    type="text"
                    inputMode="url"
                    value={draft.href}
                    placeholder="/admin/netdash/v2/speed 或 https://example.com"
                    onChange={(event) => setDraft({ ...draft, href: event.target.value })}
                  />
                </label>
                <label className={styles.wide}>
                  <span>描述</span>
                  <input
                    className="u5-input"
                    maxLength={120}
                    value={draft.description}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </label>
                <label>
                  <span>所属主机</span>
                  <input
                    className="u5-input"
                    maxLength={40}
                    list="servers-host-options"
                    value={draft.host ?? ''}
                    placeholder="飞牛NAS / 192.0.2.18 / 公网"
                    onChange={(event) => setDraft({ ...draft, host: event.target.value })}
                  />
                </label>
                <label>
                  <span>部署方式</span>
                  <input
                    className="u5-input"
                    maxLength={40}
                    value={draft.deploy ?? ''}
                    placeholder="Docker Compose / Dokploy"
                    onChange={(event) => setDraft({ ...draft, deploy: event.target.value })}
                  />
                </label>
                <label>
                  <span>探活路径</span>
                  <input
                    className="u5-input"
                    maxLength={120}
                    value={draft.probePath ?? ''}
                    placeholder="/health，留空不探测"
                    onChange={(event) => setDraft({ ...draft, probePath: event.target.value })}
                  />
                </label>
                <label>
                  <span>分组</span>
                  <select
                    className="u5-select"
                    value={draft.group}
                    onChange={(event) => setDraft({ ...draft, group: event.target.value as HomeServiceCard['group'] })}
                  >
                    {groups.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>强调色</span>
                  <select
                    className="u5-select"
                    value={draft.accent}
                    onChange={(event) => setDraft({ ...draft, accent: event.target.value as HomeServiceAccent })}
                  >
                    {ACCENTS.map((accent) => <option key={accent.id} value={accent.id}>{accent.label}</option>)}
                  </select>
                </label>
                <label>
                  <span>图标 URL（可选）</span>
                  <input
                    className="u5-input"
                    type="url"
                    value={draft.iconUrl}
                    placeholder="https://.../icon.svg"
                    onChange={(event) => setDraft({ ...draft, iconUrl: event.target.value })}
                  />
                </label>
                <label>
                  <span>Widget</span>
                  <select
                    className="u5-select"
                    value={draft.widgetId ?? ''}
                    onChange={(event) => setDraft({ ...draft, widgetId: event.target.value ? event.target.value as HomeServiceCard['widgetId'] : null })}
                  >
                    <option value="">无 Widget</option>
                    {widgets.map((widget) => <option key={widget.id} value={widget.id}>{widget.label}</option>)}
                  </select>
                </label>
                <div className={styles.editorFlags}>
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
                    />
                    <span>展示到首页</span>
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.iconTreatment === 'invert'}
                      onChange={(event) => setDraft({ ...draft, iconTreatment: event.target.checked ? 'invert' : 'normal' })}
                    />
                    <span>反色图标</span>
                  </label>
                </div>
              </div>
              <datalist id="servers-host-options">
                {hosts.filter((host) => host !== UNKNOWN_HOST).map((host) => <option key={host} value={host} />)}
              </datalist>
            </div>

            {editorError && (
              <div className={styles.editorErrorWrap}>
                <div className="u5-alert u5-alert-bad" role="alert">{editorError}</div>
              </div>
            )}

            <footer className={styles.editorFooter}>
              <button type="button" className="u5-btn u5-btn-ghost" onClick={closeEditor}>取消</button>
              <button type="submit" className="u5-btn u5-btn-primary" disabled={isSaving}>
                {isSaving ? '保存中…' : '保存'}
              </button>
            </footer>
          </form>
        </dialog>
      )}
    </div>
  );
}
