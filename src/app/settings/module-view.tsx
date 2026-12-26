'use client';

import {
  Cpu,
  LayoutGrid,
  Power,
  SlidersHorizontal,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import AIConfigPage from '@/app/ai-config/module-view';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import HomeServiceManager from '@/app/settings/home-service-manager';
import styles from '@/app/settings/settings-console.module.css';

type SettingValue = string | number | boolean;
type SettingsSection = 'home' | 'features' | 'system' | 'ai';

interface AppSetting {
  key: string;
  label: string;
  group: string;
  type: 'text' | 'password' | 'boolean' | 'number';
  description: string;
  sensitive?: boolean;
  value: SettingValue;
  source: 'database' | 'environment' | 'default';
  overridden: boolean;
  min?: number;
  max?: number;
}

interface AppFeature {
  key: string;
  label: string;
  description: string;
  value: boolean;
  overridden: boolean;
}

interface SettingsData {
  settings: AppSetting[];
  features: AppFeature[];
  canEdit: boolean;
}

const SOURCE_LABELS: Record<AppSetting['source'], string> = {
  database: '后台覆盖',
  environment: '环境默认',
  default: '代码默认',
};

const SECTION_ITEMS = [
  { id: 'home' as const, label: '首页卡片', description: '服务入口、分组与 Widget', icon: LayoutGrid },
  { id: 'features' as const, label: '功能开关', description: '页面入口和模块可见性', icon: Power },
  { id: 'system' as const, label: '系统参数', description: '服务连接与运行参数', icon: SlidersHorizontal },
  { id: 'ai' as const, label: 'AI 服务', description: '密钥、模型与 OpenClaw 路由', icon: Cpu },
];

export default function SettingsPage() {
  const [data, setData] = useState<SettingsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | number | boolean>('');
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [activeSection, setActiveSection] = useState<SettingsSection>('home');
  const [activeSettingsGroup, setActiveSettingsGroup] = useState<string | null>(null);

  const groups = useMemo(() => {
    const grouped = new Map<string, AppSetting[]>();
    data?.settings.filter((setting) => setting.group !== '网络监控').forEach((setting) => {
      const values = grouped.get(setting.group) ?? [];
      values.push(setting);
      grouped.set(setting.group, values);
    });
    return Array.from(grouped.entries());
  }, [data?.settings]);

  const selectedSettingsGroup = groups.find(([group]) => group === activeSettingsGroup) ?? groups[0];

  async function loadSettings() {
    try {
      const response = await fetch('/api/settings', { cache: 'no-store' });
      const result = await response.json() as { success?: boolean; data?: SettingsData; message?: string };
      if (!response.ok || !result.success || !result.data) throw new Error(result.message ?? '读取配置失败');
      setData(result.data);
      setMessage(null);
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : '读取配置失败' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void loadSettings(), 0);
    return () => window.clearTimeout(timer);
  }, []);

  function beginEdit(setting: AppSetting) {
    setEditingKey(setting.key);
    setDraft(setting.sensitive ? '' : setting.value);
    setMessage(null);
  }

  function cancelEdit() {
    setEditingKey(null);
    setDraft('');
  }

  async function saveSetting(setting: AppSetting, value: SettingValue, reset = false) {
    setSavingKey(setting.key);
    try {
      const response = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: setting.key, value, reset }),
      });
      const result = await response.json() as { success?: boolean; data?: SettingsData; message?: string };
      if (!response.ok || !result.success || !result.data) throw new Error(result.message ?? '保存配置失败');
      setData(result.data);
      setMessage({ type: 'success', text: `${setting.label} 已更新` });
      cancelEdit();
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : '保存配置失败' });
    } finally {
      setSavingKey(null);
    }
  }

  async function saveFeature(feature: AppFeature, value: boolean, reset = false) {
    setSavingKey(feature.key);
    try {
      const response = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feature: { key: feature.key, value, reset } }),
      });
      const result = await response.json() as { success?: boolean; data?: SettingsData; message?: string };
      if (!response.ok || !result.success || !result.data) throw new Error(result.message ?? '保存开关失败');
      setData(result.data);
      setMessage({ type: 'success', text: `${feature.label} 已更新` });
    } catch (error) {
      setMessage({ type: 'error', text: error instanceof Error ? error.message : '保存开关失败' });
    } finally {
      setSavingKey(null);
    }
  }

  if (loading) {
    return (
      <AdminConsoleShell
        eyebrow="SYSTEM / SETTINGS"
        title="系统配置"
        description="管理首页入口、功能可见性、系统参数与 AI 服务"
        layout="split"
      >
        <div className={styles.loadingPanel}>
          <i aria-hidden="true" />
          <span>加载配置中…</span>
        </div>
      </AdminConsoleShell>
    );
  }

  const canEdit = data?.canEdit === true;
  const enabledFeatureCount = data?.features.filter((feature) => feature.value).length ?? 0;
  const overriddenSettingCount = data?.settings.filter((setting) => setting.overridden).length ?? 0;

  return (
    <AdminConsoleShell
      eyebrow="SYSTEM / SETTINGS"
      title="系统配置"
      description="管理首页入口、功能可见性、系统参数与 AI 服务"
      layout="split"
    >
      <div className={styles.mobileNav}>
        <div className={`u5-capsule-seg ${styles.mobileSeg}`} role="tablist" aria-label="设置分类">
          {SECTION_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={isActive ? 'on' : undefined}
                onClick={() => setActiveSection(item.id)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      <aside className={`u5-sticky-rail ${styles.rail}`} aria-label="设置分类">
        <div className={styles.railSection}>
          <span className={styles.railHeading}>配置分区</span>
          {SECTION_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`u5-side-item ${isActive ? 'active' : ''}`}
                title={item.description}
                aria-pressed={isActive}
                onClick={() => setActiveSection(item.id)}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {groups.length > 0 && (
          <>
            <div className={styles.railDivider} />
            <div className={styles.railSection}>
              <span className={styles.railHeading}>参数分组</span>
              {groups.map(([group, settings]) => {
                const isGroupActive = activeSection === 'system' && selectedSettingsGroup?.[0] === group;
                return (
                  <button
                    key={group}
                    type="button"
                    className={`u5-side-item ${isGroupActive ? 'active' : ''}`}
                    aria-pressed={isGroupActive}
                    onClick={() => {
                      setActiveSection('system');
                      setActiveSettingsGroup(group);
                    }}
                  >
                    <span>{group}</span>
                    <span className={`u5-mono ${styles.railCount}`}>{settings.length}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}

      </aside>

      <section className={`u5-pane-scroll ${styles.pane}`} aria-label="当前设置">
        <div className={styles.paneInner}>
          <section className={styles.statusDeck} aria-label="配置概览">
            <div className={`u5-tile-soft ${styles.statusMetric}`}>
              <span>已启用功能</span>
              <strong className="u5-mono">{enabledFeatureCount}<small> / {data?.features.length ?? 0}</small></strong>
            </div>
            <div className={`u5-tile-soft ${styles.statusMetric}`}>
              <span>已覆盖参数</span>
              <strong className="u5-mono">{overriddenSettingCount}<small> 项</small></strong>
            </div>
            <div className={`u5-tile-soft ${styles.statusMetric}`}>
              <span>访问权限</span>
              <strong className={canEdit ? styles.statusGood : styles.statusMuted}>{canEdit ? '可编辑' : '只读'}</strong>
            </div>
          </section>

          {message && (
            <div className={`u5-alert ${message.type === 'success' ? 'u5-alert-ok' : 'u5-alert-bad'}`} role="status">
              {message.text}
            </div>
          )}

          {activeSection === 'home' && (
            <div className={styles.panelSection}>
              <header className={styles.panelHeader}>
                <h2 className="u5-sec-title">首页服务卡片</h2>
                <p>搜索服务后直接切换显示状态；编辑入口仅在需要时展开。</p>
              </header>
              <HomeServiceManager canEdit={canEdit} />
            </div>
          )}

          {activeSection === 'features' && (
            <div className={styles.panelSection}>
              <header className={styles.panelHeader}>
                <h2 className="u5-sec-title">功能开关</h2>
                <p>控制业务模块及其入口是否启用，不影响首页服务卡片。</p>
              </header>
              <div className={styles.featureGrid}>
                {data?.features.map((feature) => (
                  <article key={feature.key} className={`u5-panel ${styles.featureCard}`}>
                    <div className={styles.featureCopy}>
                      <div className={styles.featureHead}>
                        <strong>{feature.label}</strong>
                        <span className={`u5-badge ${feature.value ? styles.badgeOk : styles.badgeMuted}`}>
                          {feature.value ? '已启用' : '已关闭'}
                        </span>
                        {feature.overridden && (
                          <span className={`u5-badge ${styles.badgeInfo}`}>已覆盖</span>
                        )}
                      </div>
                      <p>{feature.description}</p>
                    </div>
                    <div className={styles.featureActions}>
                      <button
                        type="button"
                        disabled={!canEdit || savingKey === feature.key}
                        onClick={() => void saveFeature(feature, !feature.value)}
                        className={`u5-btn ${feature.value ? 'u5-btn-secondary' : 'u5-btn-primary'}`}
                        aria-pressed={feature.value}
                      >
                        {savingKey === feature.key ? '保存中…' : feature.value ? '关闭' : '启用'}
                      </button>
                      {feature.overridden && canEdit && (
                        <button
                          type="button"
                          disabled={savingKey === feature.key}
                          onClick={() => void saveFeature(feature, feature.value, true)}
                          className="u5-btn u5-btn-ghost"
                        >
                          恢复默认
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}

          {activeSection === 'system' && (
            <div className={styles.panelSection}>
              <header className={styles.panelHeader}>
                <h2 className="u5-sec-title">系统参数</h2>
                <p>按分组查看与覆盖运行参数，避免密钥、地址与运行配置混杂。</p>
              </header>

              <div className={styles.groupBar}>
                <div className={`u5-capsule-seg ${styles.groupSeg}`} role="tablist" aria-label="参数分组">
                  {groups.map(([group, settings]) => {
                    const isActive = selectedSettingsGroup?.[0] === group;
                    return (
                      <button
                        key={group}
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        className={isActive ? 'on' : undefined}
                        onClick={() => setActiveSettingsGroup(group)}
                      >
                        {group}
                        <span className={`u5-mono ${styles.groupSegCount}`}>{settings.length}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={`u5-panel ${styles.settingList}`}>
                {(selectedSettingsGroup?.[1] ?? []).map((setting) => {
                  const editing = editingKey === setting.key;
                  const saving = savingKey === setting.key;
                  return (
                    <article key={setting.key} className={editing ? styles.settingRowEditing : styles.settingRow}>
                      <div className={styles.settingCopy}>
                        <div className={styles.settingTitle}>
                          <strong>{setting.label}</strong>
                          <code className={styles.settingKey}>{setting.key}</code>
                          <span className={`u5-badge ${setting.overridden ? styles.badgeInfo : styles.badgeMuted}`}>
                            {SOURCE_LABELS[setting.source]}
                          </span>
                        </div>
                        <p className={styles.settingDesc}>{setting.description}</p>
                        {editing ? (
                          setting.type === 'boolean' ? (
                            <label className={styles.booleanEditor}>
                              <input
                                type="checkbox"
                                checked={draft === true}
                                onChange={(event) => setDraft(event.target.checked)}
                              />
                              <span>{draft === true ? '已启用' : '已关闭'}</span>
                            </label>
                          ) : (
                            <input
                              type={setting.type === 'password' ? 'password' : setting.type === 'number' ? 'number' : 'text'}
                              value={String(draft)}
                              min={setting.min}
                              max={setting.max}
                              onChange={(event) => setDraft(setting.type === 'number' ? Number(event.target.value) : event.target.value)}
                              placeholder={setting.sensitive ? '输入新的值，留空恢复环境默认' : '输入配置值'}
                              className={`u5-input ${styles.settingInput}`}
                              autoFocus
                            />
                          )
                        ) : (
                          <p className={styles.settingValue}>
                            {String(setting.value || '') || <span className={styles.settingEmpty}>未配置</span>}
                          </p>
                        )}
                      </div>

                      {canEdit && (
                        <div className={styles.settingActions}>
                          {editing ? (
                            <>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => void saveSetting(setting, draft)}
                                className="u5-btn u5-btn-primary"
                              >
                                {saving ? '保存中…' : '保存更改'}
                              </button>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={cancelEdit}
                                className="u5-btn u5-btn-secondary"
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => beginEdit(setting)}
                                className="u5-btn u5-btn-secondary"
                              >
                                编辑
                              </button>
                              {setting.overridden && (
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void saveSetting(setting, '', true)}
                                  className="u5-btn u5-btn-danger"
                                >
                                  恢复默认
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {activeSection === 'ai' && (
            <div className={styles.panelSection}>
              <header className={styles.panelHeader}>
                <h2 className="u5-sec-title">AI 服务配置</h2>
                <p>统一管理 OpenAI 兼容服务、各职责模型和 OpenClaw Agent 路由。</p>
              </header>
              <AIConfigPage embedded />
            </div>
          )}
        </div>
      </section>
    </AdminConsoleShell>
  );
}
