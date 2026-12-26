'use client';

import { Blocks, ExternalLink, FolderCode, Puzzle, RefreshCw, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import s from '@/app/admin/features-manager.module.css';

import type { FeatureKind, FeatureKey, FeatureStatus } from '@/app/server/features/manifest';
import type { PluginManifest } from '@/plugins/types';

interface FeatureStateItem {
  key: FeatureKey;
  kind: FeatureKind;
  pluginId: string | null;
  version: string;
  label: string;
  description: string;
  available: boolean;
  enabled: boolean;
  anonymousRead: boolean;
  anonymousReadSupported: boolean;
  dependencies: FeatureKey[];
  status: FeatureStatus;
  adminPath: string | null;
  publicPath: string | null;
  scopes: string[];
  capabilityDomains: string[];
  backgroundTasks: string[];
  routes: string[];
  notes: string | null;
}

interface PendingDisableConfirm {
  feature: FeatureStateItem;
  dependents: FeatureStateItem[];
}

const STATUS_LABEL: Record<FeatureStatus, string> = {
  disabled: '已停用',
  setup_required: '待配置',
  ready: '就绪',
  degraded: '降级',
};

/** 按产品规范，已移除独立页面入口的模块不显示“管理”跳转。 */
const NO_LINK_FEATURES = new Set<FeatureKey>(['apiDocs', 'aiUsage']);

const MODULES_CHANGED_EVENT = 'homeops:modules-changed';

function emitModulesChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(MODULES_CHANGED_EVENT));
  }
}

function resolveEntryHref(feature: FeatureStateItem): string | null {
  if (!feature.enabled || NO_LINK_FEATURES.has(feature.key)) return null;
  return feature.adminPath ?? feature.publicPath;
}

function statusBadgeClass(feature: FeatureStateItem): string {
  if (!feature.available) return s.badgeDanger;
  if (!feature.enabled || feature.status === 'disabled') return s.badgeMuted;
  if (feature.status === 'ready') return s.badgeReady;
  if (feature.status === 'setup_required') return s.badgeWarn;
  return s.badgeDanger;
}

export default function FeaturesManager() {
  const [features, setFeatures] = useState<FeatureStateItem[]>([]);
  const [plugins, setPlugins] = useState<PluginManifest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [filterKind, setFilterKind] = useState<'all' | FeatureKind>('all');
  const [query, setQuery] = useState('');
  const [pendingDisable, setPendingDisable] = useState<PendingDisableConfirm | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogTitleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (pendingDisable && !dialog.open) {
      dialog.showModal();
    } else if (!pendingDisable && dialog.open) {
      dialog.close();
    }
  }, [pendingDisable]);

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch('/api/v1/admin/features', { cache: 'no-store' });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '读取功能与插件状态失败');
      setFeatures(Array.isArray(json?.data?.features) ? json.data.features : []);
      setPlugins(Array.isArray(json?.data?.plugins) ? json.data.plugins : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取功能与插件状态失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const pluginDirectoryByKey = useMemo(() => {
    return new Map(plugins.map((item) => [item.featureKey, item.directory]));
  }, [plugins]);

  const executeUpdate = useCallback(async (
    feature: FeatureStateItem,
    body: { enabled: boolean; anonymousRead?: boolean },
  ) => {
    setSaving(feature.key);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/v1/admin/features/${feature.key}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '更新模块开关失败');
      await load();
      emitModulesChanged();
      const taskAction = json?.data?.taskAction as 'started' | 'stopped' | 'noop' | undefined;
      const taskHint = taskAction === 'started'
        ? '，后台任务已按运行策略同步'
        : taskAction === 'stopped'
          ? '，关联后台任务已停止'
          : '';
      if (body.anonymousRead !== undefined && body.enabled === feature.enabled) {
        setNotice(`已${body.anonymousRead ? '开启' : '关闭'}「${feature.label}」匿名只读访问`);
      } else {
        setNotice(`已${body.enabled ? '启用' : '停用'}「${feature.label}」${taskHint}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新模块开关失败');
    } finally {
      setSaving(null);
    }
  }, [load]);

  const requestToggleEnabled = (feature: FeatureStateItem, nextEnabled: boolean) => {
    if (!nextEnabled) {
      const dependents = features.filter(
        (other) => other.enabled && other.dependencies.includes(feature.key),
      );
      setPendingDisable({ feature, dependents });
      return;
    }
    void executeUpdate(feature, { enabled: true });
  };

  const normalizedQuery = query.trim().toLowerCase();
  const visibleFeatures = useMemo(() => {
    return features.filter((item) => {
      if (filterKind !== 'all' && item.kind !== filterKind) return false;
      if (!normalizedQuery) return true;
      const dir = pluginDirectoryByKey.get(item.key) ?? '';
      return [
        item.key,
        item.label,
        item.description,
        item.pluginId ?? '',
        dir,
        ...item.scopes,
        ...item.capabilityDomains,
        ...item.routes,
      ].join(' ').toLowerCase().includes(normalizedQuery);
    });
  }, [features, filterKind, normalizedQuery, pluginDirectoryByKey]);

  const pluginFeatures = useMemo(
    () => visibleFeatures.filter((item) => item.kind === 'plugin'),
    [visibleFeatures],
  );
  const coreFeatures = useMemo(
    () => visibleFeatures.filter((item) => item.kind === 'core'),
    [visibleFeatures],
  );

  const summary = useMemo(() => {
    const allPlugins = features.filter((item) => item.kind === 'plugin');
    const allCore = features.filter((item) => item.kind === 'core');
    return {
      pluginsEnabled: allPlugins.filter((item) => item.enabled).length,
      pluginsTotal: allPlugins.length,
      coreEnabled: allCore.filter((item) => item.enabled).length,
      coreTotal: allCore.length,
      readyCount: features.filter((item) => item.status === 'ready').length,
      taskPluginCount: allPlugins.filter((item) => item.backgroundTasks.length > 0 && item.enabled).length,
    };
  }, [features]);

  const renderCard = (feature: FeatureStateItem) => {
    const href = resolveEntryHref(feature);
    const directory = pluginDirectoryByKey.get(feature.key);
    const isSaving = saving === feature.key;

    return (
      <article key={feature.key} className={`u5-panel ${s.card}`}>
        <div className={s.cardTop}>
          <div className={s.cardMain}>
            <div className={s.titleRow}>
              <h3>{feature.label}</h3>
              <span className={`u5-badge ${feature.kind === 'plugin' ? s.badgePlugin : s.badgeMuted}`}>
                {feature.kind === 'plugin' ? `插件 v${feature.version}` : '核心模块'}
              </span>
              <span className={`u5-badge ${statusBadgeClass(feature)}`}>
                {!feature.available ? '环境硬禁用' : (STATUS_LABEL[feature.status] ?? feature.status)}
              </span>
              <span className={`u5-badge u5-mono ${s.badgeMuted}`}>{feature.key}</span>
            </div>
            <p className={s.desc}>{feature.description}</p>
          </div>

          <div className={s.controls}>
            {href && (
              <Link href={href} className="u5-btn u5-btn-secondary">
                打开页面 <ExternalLink size={12} aria-hidden="true" />
              </Link>
            )}

            {feature.anonymousReadSupported && (
              <label
                className={`${s.toggleLabel} ${feature.anonymousRead ? s.toggleActive : ''} ${(!feature.enabled || !feature.available || isSaving) ? s.toggleDisabled : ''}`}
                title={feature.enabled ? '允许未登录访客只读访问公开入口' : '启用模块后可切换匿名只读'}
              >
                <input
                  type="checkbox"
                  checked={feature.anonymousRead}
                  disabled={!feature.enabled || !feature.available || isSaving}
                  onChange={(event) => void executeUpdate(feature, {
                    enabled: feature.enabled,
                    anonymousRead: event.target.checked,
                  })}
                />
                <span>匿名只读</span>
              </label>
            )}

            <label
              className={`${s.toggleLabel} ${feature.enabled ? s.toggleActive : ''} ${(!feature.available || isSaving) ? s.toggleDisabled : ''}`}
            >
              <input
                type="checkbox"
                checked={feature.enabled}
                disabled={!feature.available || isSaving}
                onChange={(event) => requestToggleEnabled(feature, event.target.checked)}
              />
              <span>{isSaving ? '保存中…' : feature.enabled ? '已启用' : '已停用'}</span>
            </label>
          </div>
        </div>

        <div className={s.metaGrid}>
          {directory && (
            <span className={s.metaItem}>
              <FolderCode size={12} aria-hidden="true" />
              目录 <code className={s.mono}>{directory}</code>
            </span>
          )}
          {feature.scopes.length > 0 && (
            <span className={s.metaItem}>
              权限：<code className={s.mono}>{feature.scopes.join(', ')}</code>
            </span>
          )}
          {feature.capabilityDomains.length > 0 && (
            <span className={s.metaItem}>
              能力域：<code className={s.mono}>{feature.capabilityDomains.join(', ')}</code>
            </span>
          )}
          {feature.backgroundTasks.length > 0 && (
            <span className={s.metaItem}>
              后台任务：<code className={s.mono}>{feature.backgroundTasks.join(', ')}</code>
            </span>
          )}
          {feature.dependencies.length > 0 && (
            <span className={s.metaItem}>
              依赖：<code className={s.mono}>{feature.dependencies.join(', ')}</code>
            </span>
          )}
          {feature.routes.length > 0 && (
            <span className={s.metaItem}>
              路由：<code className={s.mono}>{feature.routes.join(' · ')}</code>
            </span>
          )}
        </div>

        {feature.notes && <p className={`u5-tile-soft ${s.note}`}>{feature.notes}</p>}
      </article>
    );
  };

  return (
    <AdminConsoleShell
      eyebrow="ADMIN / MODULES & PLUGINS"
      title="模块与插件管理"
      description="统一管理核心可配置模块与内置独立插件，停用不删除既有数据"
      actions={
        <button
          type="button"
          className="u5-btn u5-btn-secondary"
          disabled={loading || saving !== null}
          onClick={() => {
            setLoading(true);
            void load();
          }}
        >
          <RefreshCw size={13} aria-hidden="true" />
          刷新
        </button>
      }
    >
      <div className={s.page}>
        <dialog
          ref={dialogRef}
          className={s.confirmDialog}
          aria-labelledby={dialogTitleId}
          onCancel={(event) => {
            event.preventDefault();
            if (!saving) setPendingDisable(null);
          }}
        >
          {pendingDisable && (
            <div className={s.confirmBody}>
              <h2 id={dialogTitleId}>确认停用「{pendingDisable.feature.label}」？</h2>
              <p>
                停用后将关闭该{pendingDisable.feature.kind === 'plugin' ? '插件' : '模块'}对应的页面路由、API 接口、MCP 能力与后台定时任务，所有配置与历史数据均完整保留。
              </p>
              {pendingDisable.feature.backgroundTasks.length > 0 && (
                <p>
                  关联后台任务（{pendingDisable.feature.backgroundTasks.join('、')}）将立即停止并释放资源。
                </p>
              )}
              {pendingDisable.dependents.length > 0 && (
                <p>
                  注意：当前已启用的「{pendingDisable.dependents.map((item) => item.label).join('、')}」依赖此模块，停用后部分功能可能受限。
                </p>
              )}
              {pendingDisable.feature.notes && <p>{pendingDisable.feature.notes}</p>}
              <div className={s.confirmFooter}>
                <button
                  type="button"
                  autoFocus
                  className="u5-btn u5-btn-secondary"
                  disabled={saving !== null}
                  onClick={() => setPendingDisable(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="u5-btn u5-btn-danger-solid"
                  disabled={saving !== null}
                  onClick={() => {
                    const target = pendingDisable.feature;
                    setPendingDisable(null);
                    void executeUpdate(target, { enabled: false });
                  }}
                >
                  确认停用
                </button>
              </div>
            </div>
          )}
        </dialog>

        <div className={s.summaryGrid}>
          <div className={`u5-tile-soft ${s.summaryCard}`}>
            <small>内置插件</small>
            <strong className="u5-mono">{summary.pluginsEnabled} / {summary.pluginsTotal}</strong>
          </div>
          <div className={`u5-tile-soft ${s.summaryCard}`}>
            <small>核心模块</small>
            <strong className="u5-mono">{summary.coreEnabled} / {summary.coreTotal}</strong>
          </div>
          <div className={`u5-tile-soft ${s.summaryCard}`}>
            <small>运行就绪</small>
            <strong className="u5-mono">{summary.readyCount}</strong>
          </div>
          <div className={`u5-tile-soft ${s.summaryCard}`}>
            <small>运行中插件任务</small>
            <strong className="u5-mono">{summary.taskPluginCount}</strong>
          </div>
        </div>

        <div className={s.toolbar}>
          <div className="u5-capsule-seg" role="group" aria-label="按类型筛选">
            {([
              ['all', '全部'],
              ['core', '核心模块'],
              ['plugin', '内置插件'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={filterKind === value}
                className={filterKind === value ? 'on' : undefined}
                onClick={() => setFilterKind(value)}
              >
                {label}
              </button>
            ))}
          </div>

          <label className={`u5-search ${s.searchBox}`}>
            <Search size={14} aria-hidden="true" />
            <input
              data-inset-input
              data-1p-ignore
              autoComplete="off"
              type="search"
              aria-label="搜索模块或插件"
              placeholder="搜索名称、目录、权限或路由…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button type="button" className={s.searchClear} onClick={() => setQuery('')} aria-label="清空搜索">
                <X size={13} />
              </button>
            )}
          </label>
        </div>

        {error && <div className="u5-alert u5-alert-bad" role="alert">{error}</div>}
        {notice && <div className="u5-alert u5-alert-ok" role="status">{notice}</div>}

        {loading && features.length === 0 ? (
          <ConsoleLoading label="正在加载模块与插件" variant="cards" />
        ) : (
          <>
            {pluginFeatures.length > 0 && (
              <section className={s.section} aria-label="内置插件">
                <div className={s.sectionHeader}>
                  <h2 className={`u5-sec-title ${s.sectionTitle}`}>
                    <Puzzle size={14} aria-hidden="true" /> 内置插件（本地随项目分发）
                  </h2>
                  <span className={s.sectionHint}>位于 src/plugins/*，启动注册，完整路由 / 能力 / 任务隔离</span>
                </div>
                <div className={s.list}>{pluginFeatures.map(renderCard)}</div>
              </section>
            )}

            {coreFeatures.length > 0 && (
              <section className={s.section} aria-label="核心可配置模块">
                <div className={s.sectionHeader}>
                  <h2 className={`u5-sec-title ${s.sectionTitle}`}>
                    <Blocks size={14} aria-hidden="true" /> 核心可配置模块
                  </h2>
                  <span className={s.sectionHint}>复用统一 FeatureKey 语义与权限体系</span>
                </div>
                <div className={s.list}>{coreFeatures.map(renderCard)}</div>
              </section>
            )}

            {pluginFeatures.length === 0 && coreFeatures.length === 0 && (
              <div className={`u5-panel ${s.emptyState}`}>没有匹配的模块或插件。</div>
            )}
          </>
        )}
      </div>
    </AdminConsoleShell>
  );
}
