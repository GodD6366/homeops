'use client';

import Link from 'next/link';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import styles from '@/app/settings/home-service-manager.module.css';

import type {
  HomeServiceAccent,
  HomeServiceCard,
  HomeServiceGroupOption,
  HomeWidgetOption,
} from '@/app/types/home-service.type';

type ManagedHomeServiceCard = HomeServiceCard & { builtIn: boolean };

interface HomeServicesData {
  cards: ManagedHomeServiceCard[];
  groups: HomeServiceGroupOption[];
  widgets: HomeWidgetOption[];
}

interface HomeServicesApiResponse {
  data?: HomeServicesData;
  error?: { message?: string };
}

interface HomeServiceManagerProps {
  canEdit: boolean;
}

const ACCENT_OPTIONS: Array<{ id: HomeServiceAccent; label: string }> = [
  { id: 'cyan', label: '蓝色' },
  { id: 'green', label: '绿色' },
  { id: 'amber', label: '琥珀' },
  { id: 'pink', label: '洋红' },
  { id: 'violet', label: '紫色' },
];

const ACCENT_CLASS: Record<HomeServiceAccent, string> = {
  cyan: styles.accentCyan,
  green: styles.accentGreen,
  amber: styles.accentAmber,
  pink: styles.accentPink,
  violet: styles.accentViolet,
};

function createDraft(group: string): ManagedHomeServiceCard {
  return {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: '',
    description: '',
    href: '',
    group,
    accent: 'cyan',
    enabled: true,
    iconUrl: '',
    iconTreatment: 'normal',
    tier: 'secondary',
    host: '',
    deploy: '',
    probePath: '',
    widgetId: null,
    builtIn: false,
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export default function HomeServiceManager({ canEdit }: HomeServiceManagerProps) {
  const [data, setData] = useState<HomeServicesData | null>(null);
  const [draft, setDraft] = useState<ManagedHomeServiceCard | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');

  const loadCards = useCallback(async () => {
    try {
      const response = await fetch('/api/v1/admin/home/services', { cache: 'no-store' });
      const result = await response.json() as HomeServicesApiResponse;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? '读取首页卡片失败');
      setData(result.data);
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : '读取首页卡片失败' });
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadCards(), 0);
    return () => window.clearTimeout(timer);
  }, [loadCards]);

  const cardsByGroup = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return (data?.groups ?? [])
      .filter((group) => groupFilter === 'all' || group.id === groupFilter)
      .map((group) => ({
        ...group,
        cards: (data?.cards ?? []).filter((card) => {
          if (card.group !== group.id) return false;
          if (!normalizedQuery) return true;
          return [card.name, card.description, card.href]
            .some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
        }),
      }))
      .filter((group) => group.cards.length > 0);
  }, [data, groupFilter, query]);

  async function persistCards(cards: ManagedHomeServiceCard[], successMessage: string, closeEditor = false) {
    setIsSaving(true);
    setMessage(null);
    try {
      const response = await fetch('/api/v1/admin/home/services', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cards }),
      });
      const result = await response.json() as HomeServicesApiResponse;
      if (!response.ok || !result.data) throw new Error(result.error?.message ?? '保存首页卡片失败');
      setData(result.data);
      setMessage({ type: 'success', text: successMessage });
      if (closeEditor) setDraft(null);
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : '保存首页卡片失败' });
    } finally {
      setIsSaving(false);
    }
  }

  function setTier(card: ManagedHomeServiceCard, tier: 'primary' | 'secondary') {
    if (!data) return;
    const cards = data.cards.map((item) => item.id === card.id ? { ...item, tier } : item);
    setDraft((current) => current?.id === card.id ? { ...current, tier } : current);
    void persistCards(cards, `${card.name} 已${tier === 'primary' ? '放到首页' : '收进二级页面'}`);
  }

  function toggleCard(card: ManagedHomeServiceCard) {
    if (!data) return;
    const cards = data.cards.map((item) => item.id === card.id ? { ...item, enabled: !item.enabled } : item);
    setDraft((current) => current?.id === card.id ? { ...current, enabled: !card.enabled } : current);
    void persistCards(cards, `${card.name} 已${card.enabled ? '隐藏' : '显示'}`);
  }

  function moveCard(card: ManagedHomeServiceCard, direction: 'up' | 'down') {
    if (!data) return;
    const groupCards = data.cards.filter((item) => item.group === card.group);
    const position = groupCards.findIndex((item) => item.id === card.id);
    const targetPosition = direction === 'up' ? position - 1 : position + 1;
    if (position < 0 || targetPosition < 0 || targetPosition >= groupCards.length) return;

    const fromIndex = data.cards.findIndex((item) => item.id === card.id);
    const targetId = groupCards[targetPosition].id;
    const toIndex = data.cards.findIndex((item) => item.id === targetId);
    const cards = [...data.cards];
    [cards[fromIndex], cards[toIndex]] = [cards[toIndex], cards[fromIndex]];
    void persistCards(cards, `${card.name} 已${direction === 'up' ? '上移' : '下移'}`);
  }

  function saveDraft() {
    if (!data || !draft) return;
    const exists = data.cards.some((card) => card.id === draft.id);
    const cards = exists
      ? data.cards.map((card) => card.id === draft.id ? draft : card)
      : [...data.cards, draft];
    if (!draft.name.trim() || !isHttpUrl(draft.href) || (draft.iconUrl.trim() && !isHttpUrl(draft.iconUrl))) return;
    void persistCards(cards, `${draft.name || '新卡片'} 已保存`, true);
  }

  function deleteCard(card: ManagedHomeServiceCard) {
    if (!data || card.builtIn) return;
    if (!window.confirm(`删除自定义卡片“${card.name}”？`)) return;
    void persistCards(data.cards.filter((item) => item.id !== card.id), `${card.name} 已删除`, card.id === draft?.id);
  }

  function cardPosition(card: ManagedHomeServiceCard): { position: number; total: number } {
    const groupCards = data?.cards.filter((item) => item.group === card.group) ?? [];
    return { position: groupCards.findIndex((item) => item.id === card.id), total: groupCards.length };
  }

  const enabledCount = data?.cards.filter((card) => card.enabled).length ?? 0;
  const secondaryCount = data?.cards.filter((card) => (card.tier ?? 'secondary') === 'secondary').length ?? 0;
  const visibleCardCount = cardsByGroup.reduce((total, group) => total + group.cards.length, 0);
  const visibleEnabledCount = cardsByGroup.reduce((total, group) => total + group.cards.filter((card) => card.enabled).length, 0);
  const draftNameError = draft && !draft.name.trim() ? '请输入卡片名称' : '';
  const draftHrefError = draft && !isHttpUrl(draft.href) ? '请输入有效的 HTTP 或 HTTPS 地址' : '';
  const draftIconError = draft && draft.iconUrl.trim() && !isHttpUrl(draft.iconUrl) ? '图标地址必须是 HTTP 或 HTTPS 地址' : '';

  return (
    <section className={styles.manager}>
      <div className={styles.managerHeader}>
        <div className={styles.managerTitle}>
          <h3 className="u5-sec-title">服务目录</h3>
          {data && (
            <span className={`u5-badge u5-mono ${styles.managerStats}`}>
              {enabledCount} / {data.cards.length} 显示 · {secondaryCount} 二级页面
            </span>
          )}
        </div>
        <div className={styles.managerActions}>
          <Link href="/servers?groups=1" className="u5-btn u5-btn-secondary">
            <Pencil size={13} aria-hidden="true" />
            编辑分组
          </Link>
          <button
            type="button"
            disabled={!canEdit || isSaving || !data}
            onClick={() => setDraft(createDraft(data?.groups[0]?.id ?? ''))}
            className="u5-btn u5-btn-primary"
          >
            <Plus size={14} aria-hidden="true" />
            新增卡片
          </button>
        </div>
      </div>

      {message && (
        <div className={`u5-alert ${message.type === 'success' ? 'u5-alert-ok' : 'u5-alert-bad'}`} role="status">
          {message.text}
        </div>
      )}

      <div className={styles.toolbar}>
        <div className={`u5-search ${styles.searchBox}`}>
          <Search size={14} aria-hidden="true" />
          <input
            data-inset-input
            data-1p-ignore
            autoComplete="off"
            aria-label="搜索服务"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索服务名称或地址"
          />
          {query && (
            <button type="button" className={styles.searchClear} onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={13} />
            </button>
          )}
        </div>
        <div className={`u5-capsule-seg ${styles.groupFilters}`} aria-label="服务分组">
          <button
            type="button"
            aria-pressed={groupFilter === 'all'}
            className={groupFilter === 'all' ? 'on' : undefined}
            onClick={() => setGroupFilter('all')}
          >
            全部
          </button>
          {data?.groups.map((group) => (
            <button
              key={group.id}
              type="button"
              aria-pressed={groupFilter === group.id}
              className={groupFilter === group.id ? 'on' : undefined}
              onClick={() => setGroupFilter(group.id)}
            >
              {group.label}
            </button>
          ))}
        </div>
      </div>

      {draft && data && (
        <form
          className={`u5-panel ${styles.editor}`}
          noValidate
          onSubmit={(event) => { event.preventDefault(); saveDraft(); }}
        >
          <div className={styles.editorHeader}>
            <div className={styles.editorHeaderCopy}>
              <h4 className="u5-sec-title">
                {data.cards.some((card) => card.id === draft.id) ? `编辑 ${draft.name}` : '新增服务卡片'}
              </h4>
              <p>图标地址可以留空，系统会按服务名称自动匹配现有图标。</p>
            </div>
            <button type="button" className="u5-close" onClick={() => setDraft(null)} aria-label="关闭编辑器">
              <X size={15} />
            </button>
          </div>

          <div className={styles.editorGrid}>
            <label>
              <span>卡片名称</span>
              <input
                className="u5-input"
                required
                maxLength={60}
                value={draft.name}
                aria-invalid={Boolean(draftNameError)}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
              {draftNameError && <small className={styles.fieldError}>{draftNameError}</small>}
            </label>
            <label>
              <span>服务地址</span>
              <input
                className="u5-input"
                required
                type="url"
                value={draft.href}
                aria-invalid={Boolean(draftHrefError)}
                placeholder="https://example.com"
                onChange={(event) => setDraft({ ...draft, href: event.target.value })}
              />
              {draftHrefError && <small className={styles.fieldError}>{draftHrefError}</small>}
            </label>
            <label className={styles.fullField}>
              <span>描述</span>
              <input
                className="u5-input"
                maxLength={120}
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </label>
            <label>
              <span>图标 URL（可选）</span>
              <input
                className="u5-input"
                type="url"
                value={draft.iconUrl}
                aria-invalid={Boolean(draftIconError)}
                onChange={(event) => setDraft({ ...draft, iconUrl: event.target.value })}
                placeholder="https://.../icon.svg"
              />
              {draftIconError && <small className={styles.fieldError}>{draftIconError}</small>}
            </label>
            <label>
              <span>首页层级</span>
              <select
                className="u5-select"
                value={draft.tier ?? 'secondary'}
                onChange={(event) => setDraft({ ...draft, tier: event.target.value as 'primary' | 'secondary' })}
              >
                <option value="primary">首页直接展示</option>
                <option value="secondary">二级页面（默认）</option>
              </select>
            </label>
            <label>
              <span>所属主机（可选）</span>
              <input
                className="u5-input"
                maxLength={40}
                value={draft.host ?? ''}
                onChange={(event) => setDraft({ ...draft, host: event.target.value })}
                placeholder="飞牛NAS / 192.0.2.18 / 公网"
              />
            </label>
            <label>
              <span>部署方式（可选）</span>
              <input
                className="u5-input"
                maxLength={40}
                value={draft.deploy ?? ''}
                onChange={(event) => setDraft({ ...draft, deploy: event.target.value })}
                placeholder="Docker Compose / Dokploy / macOS App"
              />
            </label>
            <label>
              <span>探活路径（可选）</span>
              <input
                className="u5-input"
                maxLength={120}
                value={draft.probePath ?? ''}
                onChange={(event) => setDraft({ ...draft, probePath: event.target.value })}
                placeholder="/health，留空则不探活"
              />
            </label>
            <label>
              <span>分组</span>
              <select
                className="u5-select"
                value={draft.group}
                onChange={(event) => setDraft({ ...draft, group: event.target.value as HomeServiceCard['group'] })}
              >
                {data.groups.map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}
              </select>
            </label>
            <label>
              <span>Widget</span>
              <select
                className="u5-select"
                value={draft.widgetId ?? ''}
                onChange={(event) => setDraft({ ...draft, widgetId: event.target.value ? event.target.value as HomeServiceCard['widgetId'] : null })}
              >
                <option value="">无 Widget</option>
                {data.widgets.map((widget) => <option key={widget.id} value={widget.id}>{widget.label}</option>)}
              </select>
            </label>
            <fieldset>
              <legend>强调色</legend>
              <div className={styles.accentOptions}>
                {ACCENT_OPTIONS.map((accent) => (
                  <button
                    key={accent.id}
                    type="button"
                    aria-pressed={draft.accent === accent.id}
                    onClick={() => setDraft({ ...draft, accent: accent.id })}
                    className={`${styles.accentOption} ${ACCENT_CLASS[accent.id]} ${draft.accent === accent.id ? styles.accentSelected : ''}`}
                  >
                    <span className={styles.accentDot} aria-hidden="true" />
                    {accent.label}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>

          <div className={styles.editorFooter}>
            <div className={styles.editorChecks}>
              <label>
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
                />
                <span>显示卡片</span>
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
            <div className={styles.editorSubmitGroup}>
              <button type="button" onClick={() => setDraft(null)} className="u5-btn u5-btn-ghost">取消</button>
              <button
                type="submit"
                disabled={isSaving || Boolean(draftNameError || draftHrefError || draftIconError)}
                className="u5-btn u5-btn-primary"
              >
                {isSaving ? '保存中…' : '保存卡片'}
              </button>
            </div>
          </div>
        </form>
      )}

      {!data ? (
        <div className={`u5-panel ${styles.empty}`}>加载首页卡片中…</div>
      ) : cardsByGroup.length === 0 ? (
        <div className={`u5-panel ${styles.empty}`}>没有匹配的服务卡片，换个关键词或分组试试。</div>
      ) : (
        <div className={styles.directory}>
          <div className={`u5-mono ${styles.resultMeta}`}>
            当前列表 {visibleCardCount} 张 · 已启用 {visibleEnabledCount} 张
          </div>
          <div className={styles.groupGrid}>
            {cardsByGroup.map((group) => (
              <section key={group.id} className={`u5-panel ${styles.serviceGroup}`}>
                <header className={styles.groupHead}>
                  <div className={styles.groupHeadTitle}>
                    <strong className="u5-sec-title">{group.label}</strong>
                    {group.short && <span className={styles.groupShort}>{group.short}</span>}
                  </div>
                  <div className={styles.groupHeadActions}>
                    <span className={`u5-badge u5-mono ${styles.countBadge}`}>
                      {String(group.cards.length).padStart(2, '0')}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => setDraft(createDraft(group.id))}
                        className="u5-btn u5-btn-ghost u5-btn-icon"
                        aria-label={`在 ${group.label} 新增卡片`}
                        title={`在 ${group.label} 新增卡片`}
                      >
                        <Plus size={13} />
                      </button>
                    )}
                  </div>
                </header>
                <div className={styles.serviceList}>
                  {group.cards.map((card) => (
                    <article
                      key={card.id}
                      className={`${styles.serviceRow} ${card.enabled ? '' : styles.serviceDisabled}`}
                    >
                      <div className={styles.serviceCopy}>
                        <div className={styles.serviceName}>
                          <span className={`${styles.serviceDot} ${ACCENT_CLASS[card.accent]}`} aria-hidden="true" />
                          <strong>{card.name}</strong>
                          {(card.tier ?? 'secondary') === 'primary' && (
                            <span className={`u5-badge ${styles.badgeInfo}`}>首页</span>
                          )}
                          {card.widgetId && (
                            <span className={`u5-badge ${styles.badgeMuted}`}>Widget</span>
                          )}
                        </div>
                        <div className={styles.serviceDescription}>{card.description || '未填写描述'}</div>
                        <div className={styles.serviceUrl} title={card.href}>
                          <ExternalLink size={10} aria-hidden="true" />
                          <span>{card.href}</span>
                        </div>
                      </div>
                      <div className={styles.serviceActions}>
                        <div className={styles.reorderActions} aria-label={`${card.name} 排序`}>
                          {(() => {
                            const { position, total } = cardPosition(card);
                            return (
                              <>
                                <button
                                  type="button"
                                  disabled={!canEdit || isSaving || position <= 0}
                                  onClick={() => moveCard(card, 'up')}
                                  className="u5-btn u5-btn-ghost u5-btn-icon"
                                  aria-label={`上移 ${card.name}`}
                                >
                                  <ChevronUp size={13} />
                                </button>
                                <button
                                  type="button"
                                  disabled={!canEdit || isSaving || position < 0 || position >= total - 1}
                                  onClick={() => moveCard(card, 'down')}
                                  className="u5-btn u5-btn-ghost u5-btn-icon"
                                  aria-label={`下移 ${card.name}`}
                                >
                                  <ChevronDown size={13} />
                                </button>
                              </>
                            );
                          })()}
                        </div>
                        <button
                          type="button"
                          disabled={!canEdit || isSaving}
                          onClick={() => setTier(card, (card.tier ?? 'secondary') === 'primary' ? 'secondary' : 'primary')}
                          className="u5-btn u5-btn-secondary"
                        >
                          {(card.tier ?? 'secondary') === 'primary' ? '首页' : '二级'}
                        </button>
                        <button
                          type="button"
                          disabled={!canEdit || isSaving}
                          onClick={() => toggleCard(card)}
                          className={`u5-btn ${card.enabled ? styles.visibilityOn : 'u5-btn-secondary'}`}
                          aria-label={`${card.enabled ? '隐藏' : '显示'} ${card.name}`}
                        >
                          {card.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                          <span>{card.enabled ? '显示中' : '已隐藏'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!canEdit || isSaving}
                          onClick={() => setDraft({ ...card })}
                          className="u5-btn u5-btn-ghost u5-btn-icon"
                          aria-label={`编辑 ${card.name}`}
                        >
                          <Pencil size={13} />
                        </button>
                        {!card.builtIn && (
                          <button
                            type="button"
                            disabled={!canEdit || isSaving}
                            onClick={() => deleteCard(card)}
                            className={`u5-btn u5-btn-ghost u5-btn-icon ${styles.deleteBtn}`}
                            aria-label={`删除 ${card.name}`}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
