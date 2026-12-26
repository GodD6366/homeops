'use client';

import {
  CheckCircle2,
  Copy,
  KeyRound,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import {
  emptyHostDraft,
  fetchApiJson,
  hostToDraft,
  ROLE_LABELS,
  SSH_AUTH_LABELS,
  suggestionToDraft,
  TRANSPORT_LABELS,
} from '@/app/netdash/v2/infrastructure-format';
import s from '@/app/netdash/v2/infrastructure.module.css';

import type {
  HostConnectionTestResult,
  HostKeyScanResult,
  InfraHostInput,
  InfraHostPublic,
  InfraHostRole,
  InfraHostSuggestion,
  InfraSshAuthType,
  InfraSshEnrollment,
  InfraTransport,
} from '@/app/types/netdash-infra.type';

interface EncryptionInfo {
  hasKey: boolean;
  plaintextMode: boolean;
  activeKeyId: string | null;
}

interface HostConfigModalProps {
  hosts: InfraHostPublic[];
  suggestions: InfraHostSuggestion[];
  serviceHostTags: string[];
  encryption: EncryptionInfo | null;
  canEdit: boolean;
  initialDraft?: InfraHostInput | null;
  initialEditingHost?: InfraHostPublic | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

/**
 * 多主机配置弹窗（原生 <dialog>）：
 * - 查看/新增/编辑/删除多主机配置；
 * - 支持一键从现有服务目录导入预填；
 * - SSH 强制扫描并固定主机公钥指纹，托管私钥/Token 仅写入、永不回传浏览器。
 */
export function HostConfigModal({
  hosts,
  suggestions,
  serviceHostTags,
  encryption,
  canEdit,
  initialDraft,
  initialEditingHost,
  onClose,
  onSaved,
}: HostConfigModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pointerDownOutsideRef = useRef(false);

  const [view, setView] = useState<'list' | 'form'>(() =>
    initialEditingHost || initialDraft || (hosts.length === 0 && canEdit) ? 'form' : 'list',
  );
  const [editingHost, setEditingHost] = useState<InfraHostPublic | null>(() => initialEditingHost ?? null);
  const [draft, setDraft] = useState<InfraHostInput>(() =>
    initialEditingHost ? hostToDraft(initialEditingHost) : (initialDraft ?? emptyHostDraft()),
  );
  const [useCommand, setUseCommand] = useState(!initialEditingHost && Boolean(encryption?.hasKey));
  const [enrollment, setEnrollment] = useState<InfraSshEnrollment | null>(null);
  const [fingerprintChecked, setFingerprintChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  const enrolling = useCommand && draft.transport === 'ssh';
  const [scanResult, setScanResult] = useState<HostKeyScanResult | null>(null);
  const [testResult, setTestResult] = useState<HostConnectionTestResult | null>(null);
  const [listTestResults, setListTestResults] = useState<Record<string, HostConnectionTestResult>>({});
  const [testingHostId, setTestingHostId] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [deleteConfirmHost, setDeleteConfirmHost] = useState<InfraHostPublic | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  function resetEnrollment() {
    setEnrollment(null);
    setFingerprintChecked(false);
    setCopied(false);
  }

  async function prepareEnrollment() {
    resetEnrollment();
    setIsScanning(true);
    setError('');
    setNotice('');
    try {
      setEnrollment(await fetchApiJson<InfraSshEnrollment>('/api/netdash/infra/hosts/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'prepare-enrollment',
          draft: {
            id: editingHost?.id,
            transport: 'ssh',
            sshHost: draft.sshHost,
            sshPort: draft.sshPort,
            sshUser: draft.sshUser,
          },
        }),
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成接入命令失败');
    } finally {
      setIsScanning(false);
    }
  }

  async function copyCommand() {
    if (!enrollment) return;
    try {
      await navigator.clipboard.writeText(enrollment.command);
      setCopied(true);
    } catch {
      setError('当前浏览器无法自动复制，请选中命令手动复制');
    }
  }

  function startCreate(preset?: InfraHostInput) {
    setError('');
    setNotice('');
    setScanResult(null);
    setTestResult(null);
    setEditingHost(null);
    resetEnrollment();
    setUseCommand(Boolean(encryption?.hasKey));
    setDraft(preset ?? emptyHostDraft());
    setView('form');
  }

  function startEdit(host: InfraHostPublic) {
    setError('');
    setNotice('');
    setScanResult(null);
    setTestResult(null);
    setEditingHost(host);
    resetEnrollment();
    setUseCommand(false);
    setDraft(hostToDraft(host));
    setView('form');
  }

  function updateTransport(nextTransport: InfraTransport) {
    resetEnrollment();
    setDraft((prev) => ({
      ...prev,
      transport: nextTransport,
      capabilities: {
        metrics: prev.capabilities.metrics,
        docker: nextTransport === 'ssh' || nextTransport === 'local' ? prev.capabilities.docker : false,
        drive: nextTransport === 'openwrt' ? false : prev.capabilities.drive,
      },
    }));
  }

  async function handleScanHostKey() {
    if (!draft.sshHost?.trim()) {
      setError('请先填写 SSH 主机地址');
      return;
    }
    setError('');
    setNotice('');
    setIsScanning(true);
    try {
      const result = await fetchApiJson<HostKeyScanResult>('/api/netdash/infra/hosts/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'scan-key',
          host: draft.sshHost.trim(),
          port: draft.sshPort ?? 22,
        }),
      });
      setScanResult(result);
      setDraft((prev) => ({
        ...prev,
        knownHostKey: result.combinedKnownHosts,
        clearKnownHostKey: false,
      }));
      setNotice(`已获取 ${result.keys.length} 条主机公钥，请核对 SHA256 指纹后保存。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '扫描 SSH 主机公钥失败');
    } finally {
      setIsScanning(false);
    }
  }

  async function handleTestDraft() {
    setError('');
    setTestResult(null);
    setIsTesting(true);
    try {
      const result = await fetchApiJson<HostConnectionTestResult>('/api/netdash/infra/hosts/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'test-connection', draft }),
      });
      setTestResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接测试失败');
    } finally {
      setIsTesting(false);
    }
  }

  async function handleTestSavedHost(hostId: string) {
    setError('');
    setTestingHostId(hostId);
    try {
      const result = await fetchApiJson<HostConnectionTestResult>('/api/netdash/infra/hosts/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'test-connection', hostId }),
      });
      setListTestResults((prev) => ({ ...prev, [hostId]: result }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接测试失败');
    } finally {
      setTestingHostId(null);
    }
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!canEdit || isSaving || (enrolling && (!enrollment || !fingerprintChecked))) return;
    setError('');
    setNotice('');
    setIsSaving(true);
    try {
      const method = !enrolling && editingHost ? 'PUT' : 'POST';
      const path = enrolling ? '/api/netdash/infra/hosts/probe' : '/api/netdash/infra/hosts';
      const input = editingHost ? { ...draft, id: editingHost.id } : draft;
      await fetchApiJson<{ host: InfraHostPublic; message: string }>(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(enrolling ? {
          mode: 'finish-enrollment',
          enrollmentId: enrollment?.id,
          confirmedFingerprint: fingerprintChecked,
          draft: { ...input, sshPrivateKey: undefined, knownHostKey: undefined },
        } : input),
      });
      await onSaved();
      setNotice(editingHost ? `已保存主机「${draft.name}」` : `已新增主机「${draft.name}」`);
      setView('list');
      setEditingHost(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存主机配置失败');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleConfirmDelete(host: InfraHostPublic) {
    if (!canEdit || isSaving) return;
    setIsSaving(true);
    setError('');
    try {
      await fetchApiJson<{ deletedId: string }>(`/api/netdash/infra/hosts?id=${encodeURIComponent(host.id)}`, {
        method: 'DELETE',
      });
      setDeleteConfirmHost(null);
      await onSaved();
      setNotice(`已删除主机「${host.name}」`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除主机失败');
    } finally {
      setIsSaving(false);
    }
  }

  function isPointerOutsideDialog(event: React.PointerEvent<HTMLDialogElement>): boolean {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left
      || event.clientX > rect.right
      || event.clientY < rect.top
      || event.clientY > rect.bottom;
  }

  return (
    <dialog
      ref={dialogRef}
      className={s.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onPointerDown={(event) => {
        pointerDownOutsideRef.current = isPointerOutsideDialog(event);
      }}
      onPointerUp={(event) => {
        if (pointerDownOutsideRef.current && isPointerOutsideDialog(event)) {
          onClose();
        }
        pointerDownOutsideRef.current = false;
      }}
    >
      <div className={s.dialogInner}>
        <header className={s.dialogHeader}>
          <div className={s.dialogTitleGroup}>
            <h1 id={titleId}>
              <Server size={15} aria-hidden="true" />
              {view === 'list' ? '多主机接入与配置' : editingHost ? `编辑主机 · ${editingHost.name}` : '新增监控主机'}
            </h1>
            <small>
              支持 SSH（强制主机密钥校验）、本机、Proxmox VE API 与 OpenWrt ubus；凭据仅服务端加密使用，永不回传浏览器。
            </small>
          </div>
          <button type="button" className="u5-close" onClick={onClose} aria-label="关闭弹窗">
            <X size={15} />
          </button>
        </header>

        <div className={s.dialogBody}>
          {error && <div className="u5-alert u5-alert-bad" role="alert"><span>{error}</span></div>}
          {notice && <div className="u5-alert u5-alert-ok" role="status"><span>{notice}</span></div>}

          {view === 'list' ? (
            <div className={s.hostManager}>
              <div className={s.hostManagerBar}>
                <span className="u5-mono">已配置 {hosts.length} 台主机</span>
                {canEdit && (
                  <button type="button" className="u5-btn u5-btn-primary" onClick={() => startCreate()}>
                    <Plus size={13} aria-hidden="true" />
                    新增主机
                  </button>
                )}
              </div>

              {hosts.length === 0 ? (
                <div className={`u5-panel ${s.emptyCard}`}>
                  <p>尚未配置任何服务器、Docker 宿主机或飞牛 NAS。</p>
                  <small>点击「新增主机」或下方「从服务目录快速导入」接入真实设备。</small>
                </div>
              ) : (
                <div className={s.configuredList}>
                  {hosts.map((host) => {
                    const tested = listTestResults[host.id];
                    return (
                      <article key={host.id} className={`u5-panel ${s.configuredItem}`}>
                        <div className={s.configuredHead}>
                          <div>
                            <strong>{host.name}</strong>
                            <span className={`u5-badge ${s.badgeBlue}`}>{ROLE_LABELS[host.role]}</span>
                            <span className={`u5-badge ${s.badgeNeutral}`}>{TRANSPORT_LABELS[host.transport]}</span>
                            {!host.enabled && <span className={`u5-badge ${s.badgeWarn}`}>已停用</span>}
                          </div>
                          <div className={s.configuredActions}>
                            {canEdit && (
                              <button
                                type="button"
                                className="u5-btn u5-btn-secondary"
                                disabled={testingHostId === host.id}
                                onClick={() => void handleTestSavedHost(host.id)}
                              >
                                <PlugZap size={12} aria-hidden="true" />
                                {testingHostId === host.id ? '测试中…' : '测试'}
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                className="u5-btn u5-btn-secondary"
                                onClick={() => startEdit(host)}
                              >
                                <Pencil size={12} aria-hidden="true" />
                                编辑
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                className="u5-btn u5-btn-danger u5-btn-icon"
                                onClick={() => setDeleteConfirmHost(host)}
                                aria-label={`删除 ${host.name}`}
                              >
                                <Trash2 size={12} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className={s.configuredMeta}>
                          {host.transport === 'ssh' && (
                            <span>
                              <code className={s.mono}>{host.sshUser}@{host.sshHost}:{host.sshPort}</code>
                              {host.hostKeyFingerprint && (
                                <span className={s.fingerprintPill} title={host.hostKeyFingerprint}>
                                  <ShieldCheck size={11} aria-hidden="true" />
                                  {host.hostKeyFingerprint.slice(0, 26)}…
                                </span>
                              )}
                            </span>
                          )}
                          {host.transport === 'proxmox' && (
                            <span>{host.useEnvProxmox ? '复用全局 PROXMOX 环境变量' : host.apiUrl}</span>
                          )}
                          {host.transport === 'openwrt' && <span>复用 NetDash OpenWrt ubus 连接</span>}
                          {host.transport === 'local' && <span>HomeOps 所在本机</span>}
                          {host.serviceHostTag && <span>关联服务主机：{host.serviceHostTag}</span>}
                          <span>
                            能力：
                            {[
                              host.capabilities.metrics && '主机监控',
                              host.capabilities.docker && 'Docker',
                              host.capabilities.drive && '只读存储',
                            ].filter(Boolean).join(' · ')}
                          </span>
                        </div>

                        {tested && (
                          <p className={tested.ok ? s.inlineSuccess : s.inlineError} role="status">
                            {tested.ok ? <CheckCircle2 size={12} aria-hidden="true" /> : <ShieldAlert size={12} aria-hidden="true" />}
                            {tested.message}（{tested.latencyMs} ms）
                          </p>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}

              {deleteConfirmHost && (
                <div className={`u5-alert u5-alert-bad ${s.inlineConfirm}`} role="alert">
                  <div>
                    <strong>确认删除主机「{deleteConfirmHost.name}」？</strong>
                    <small>仅移除 HomeOps 内的监控配置与托管凭据，不会触碰远端设备。</small>
                  </div>
                  <div className={s.inlineConfirmActions}>
                    <button
                      type="button"
                      className="u5-btn u5-btn-secondary"
                      autoFocus
                      onClick={() => setDeleteConfirmHost(null)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="u5-btn u5-btn-danger-solid"
                      disabled={isSaving}
                      onClick={() => void handleConfirmDelete(deleteConfirmHost)}
                    >
                      {isSaving ? '删除中…' : '确认删除'}
                    </button>
                  </div>
                </div>
              )}

              {canEdit && suggestions.some((item) => !item.alreadyConfigured) && (
                <section className={s.suggestSection}>
                  <h2 className="u5-sec-title">从现有服务目录快速导入</h2>
                  <div className={s.suggestGrid}>
                    {suggestions.filter((item) => !item.alreadyConfigured).map((item) => (
                      <div key={item.id} className={`u5-tile-soft ${s.suggestCard}`}>
                        <div>
                          <strong>{item.name}</strong>
                          <small>{item.hint}</small>
                        </div>
                        <button
                          type="button"
                          className="u5-btn u5-btn-secondary"
                          onClick={() => startCreate(suggestionToDraft(item))}
                        >
                          <Plus size={12} aria-hidden="true" />
                          预填接入
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          ) : (
            <form id="infra-host-form" className={s.hostForm} onSubmit={(event) => void handleSave(event)}>
              <div className={s.formGrid}>
                <label className={s.field}>
                  <span>主机名称 *</span>
                  <input
                    className="u5-input"
                    required
                    maxLength={60}
                    autoFocus
                    placeholder="如：飞牛 NAS / 主服务器 192.0.2.18"
                    value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                  />
                </label>

                <label className={s.field}>
                  <span>主机角色</span>
                  <select
                    className="u5-select"
                    value={draft.role}
                    onChange={(event) => setDraft({ ...draft, role: event.target.value as InfraHostRole })}
                  >
                    {Object.entries(ROLE_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                </label>

                <label className={s.field}>
                  <span>连接方式</span>
                  <select
                    className="u5-select"
                    value={draft.transport}
                    disabled={isScanning || isSaving}
                    onChange={(event) => updateTransport(event.target.value as InfraTransport)}
                  >
                    {Object.entries(TRANSPORT_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                </label>

                <label className={s.field}>
                  <span>关联原服务视角主机标签</span>
                  <input
                    className="u5-input"
                    maxLength={48}
                    list="infra-service-host-tags"
                    placeholder="如：飞牛NAS / 192.0.2.18 / PVE 192.0.2.17"
                    value={draft.serviceHostTag ?? ''}
                    onChange={(event) => setDraft({ ...draft, serviceHostTag: event.target.value })}
                  />
                  <datalist id="infra-service-host-tags">
                    {serviceHostTags.map((tag) => <option key={tag} value={tag} />)}
                  </datalist>
                </label>

                <label className={`${s.field} ${s.fieldWide}`}>
                  <span>备注说明</span>
                  <input
                    className="u5-input"
                    maxLength={160}
                    placeholder="可选，如机柜位置、主要用途"
                    value={draft.description ?? ''}
                    onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                  />
                </label>
              </div>

              <fieldset className={`u5-tile-soft ${s.checkRow}`}>
                <legend>启用能力与状态</legend>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.enabled !== false}
                    onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
                  />
                  启用该主机
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.capabilities.metrics}
                    onChange={(event) => setDraft({
                      ...draft,
                      capabilities: { ...draft.capabilities, metrics: event.target.checked },
                    })}
                  />
                  服务器监控（CPU/内存/负载/温度）
                </label>
                {(draft.transport === 'ssh' || draft.transport === 'local') && (
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.capabilities.docker}
                      onChange={(event) => setDraft({
                        ...draft,
                        capabilities: { ...draft.capabilities, docker: event.target.checked },
                      })}
                    />
                    Docker 容器管理
                  </label>
                )}
                {draft.transport !== 'openwrt' && !(draft.transport === 'proxmox' && draft.proxmoxGuestId !== undefined) && (
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.capabilities.drive}
                      onChange={(event) => setDraft({
                        ...draft,
                        capabilities: { ...draft.capabilities, drive: event.target.checked },
                      })}
                    />
                    飞牛 / 存储只读监测
                  </label>
                )}
              </fieldset>

              {draft.transport === 'ssh' && (
                <section className={`u5-tile-soft ${s.subPanel}`}>
                  <h2 className="u5-sec-title">SSH 受控连接与主机密钥校验</h2>
                  <div className={s.formGrid}>
                    <label className={s.field}>
                      <span>SSH 地址 (IP / 域名) *</span>
                      <input
                        className={`u5-input ${s.mono}`}
                        required
                        placeholder="如：192.0.2.12"
                        value={draft.sshHost ?? ''}
                        disabled={isScanning || isSaving}
                        onChange={(event) => {
                          resetEnrollment();
                          setDraft({ ...draft, sshHost: event.target.value });
                        }}
                      />
                    </label>
                    <label className={s.field}>
                      <span>SSH 端口</span>
                      <input
                        className={`u5-input ${s.mono}`}
                        type="number"
                        min={1}
                        max={65535}
                        value={draft.sshPort ?? 22}
                        disabled={isScanning || isSaving}
                        onChange={(event) => {
                          resetEnrollment();
                          setDraft({ ...draft, sshPort: Number(event.target.value) || 22 });
                        }}
                      />
                    </label>
                    <label className={s.field}>
                      <span>SSH 用户名 *</span>
                      <input
                        className={`u5-input ${s.mono}`}
                        required
                        placeholder="如：root 或运维只读用户"
                        value={draft.sshUser ?? ''}
                        disabled={isScanning || isSaving}
                        onChange={(event) => {
                          resetEnrollment();
                          setDraft({ ...draft, sshUser: event.target.value });
                        }}
                      />
                    </label>
                    <label className={s.field}>
                      <span>认证方式</span>
                      <select
                        className="u5-select"
                        disabled={isScanning || isSaving}
                        value={enrolling ? 'command' : (draft.sshAuthType ?? 'key-inline')}
                        onChange={(event) => {
                          const method = event.target.value;
                          setUseCommand(method === 'command');
                          resetEnrollment();
                          setScanResult(null);
                          setTestResult(null);
                          if (method !== 'command') setDraft({ ...draft, sshAuthType: method as InfraSshAuthType });
                        }}
                      >
                        <option value="command" disabled={!encryption?.hasKey}>
                          {encryption?.hasKey ? '一键接入（专用密钥）' : '一键接入（需开启配置加密）'}
                        </option>
                        {Object.entries(SSH_AUTH_LABELS).map(([key, label]) => (
                          <option key={key} value={key}>{label}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {enrolling ? (
                    <div className={s.hostKeyBox}>
                      <div className={s.hostKeyHead}>
                        <span><KeyRound size={13} aria-hidden="true" />一键接入</span>
                        <button
                          className="u5-btn u5-btn-secondary"
                          type="button"
                          disabled={isScanning || isSaving || !draft.sshHost?.trim() || !draft.sshUser?.trim()}
                          onClick={() => void prepareEnrollment()}
                        >
                          {isScanning ? '正在获取指纹…' : enrollment ? '重新生成' : '生成接入命令'}
                        </button>
                      </div>
                      <p className={s.helpText}>
                        HomeOps 为这台主机生成独立密钥。请用目标账号在服务器终端执行命令，追加公钥并打印主机指纹。原有登录方式保留。
                      </p>
                      {enrollment && (
                        <>
                          <div className={s.hostKeyHead}>
                            <span className="u5-mono">{draft.sshUser}@{draft.sshHost} · 请在 30 分钟内验证</span>
                            <button type="button" className="u5-btn u5-btn-primary" onClick={() => void copyCommand()}>
                              <Copy size={13} aria-hidden="true" />{copied ? '已复制' : '复制命令'}
                            </button>
                          </div>
                          <label className={s.field}>
                            <textarea
                              className={`u5-textarea ${s.mono}`}
                              readOnly
                              spellCheck={false}
                              rows={4}
                              aria-label="专用公钥安装命令"
                              onFocus={(event) => event.currentTarget.select()}
                              value={enrollment.command}
                            />
                          </label>
                          <div className={s.fingerprintList}>
                            <code>{enrollment.fingerprint}</code>
                            <label>
                              <input
                                type="checkbox"
                                checked={fingerprintChecked}
                                onChange={(event) => setFingerprintChecked(event.target.checked)}
                              />
                              已核对终端输出中包含上述主机指纹
                            </label>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <>
                      {draft.sshAuthType === 'key-file' && (
                        <label className={s.field}>
                          <span>服务端私钥文件路径 *</span>
                          <input
                            className={`u5-input ${s.mono}`}
                            required
                            placeholder="/root/.ssh/id_ed25519"
                            value={draft.sshKeyPath ?? ''}
                            onChange={(event) => setDraft({ ...draft, sshKeyPath: event.target.value })}
                          />
                        </label>
                      )}

                      {draft.sshAuthType === 'key-inline' && (
                        <div className={s.secretFieldBlock}>
                          {encryption && !encryption.hasKey && !encryption.plaintextMode && (
                            <div className="u5-alert u5-alert-warn">
                              <span>
                                服务端尚未配置 <code>CONFIG_ENCRYPTION_KEY</code>，托管私钥加密写入将被拒绝；建议改用「服务端私钥文件路径」或「SSH Agent」。
                              </span>
                            </div>
                          )}
                          <label className={s.field}>
                            <span>
                              SSH 私钥内容（仅写入，保存后永不回传浏览器）
                              {editingHost?.hasInlineKey && <span className={`u5-badge ${s.badgeOk}`}>已安全保存</span>}
                            </span>
                            <textarea
                              className={`u5-textarea ${s.mono}`}
                              rows={4}
                              spellCheck={false}
                              autoComplete="off"
                              placeholder={editingHost?.hasInlineKey
                                ? '留空保持已加密私钥不变；如需更换请粘贴新的 OpenSSH / PEM 私钥'
                                : '-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----'}
                              value={draft.sshPrivateKey ?? ''}
                              onChange={(event) => setDraft({ ...draft, sshPrivateKey: event.target.value })}
                            />
                          </label>
                        </div>
                      )}

                      {draft.sshAuthType === 'agent' && (
                        <p className={s.helpText}>
                          使用服务端运行环境的 SSH Agent（<code>SSH_AUTH_SOCK</code>）或默认密钥，不向数据库写入私钥。
                        </p>
                      )}

                      <div className={s.hostKeyBox}>
                        <div className={s.hostKeyHead}>
                          <span>
                            <KeyRound size={13} aria-hidden="true" />
                            主机公钥固定（StrictHostKeyChecking=yes，必填）
                          </span>
                          <button
                            type="button"
                            className="u5-btn u5-btn-secondary"
                            disabled={isScanning || !draft.sshHost?.trim()}
                            onClick={() => void handleScanHostKey()}
                          >
                            <RefreshCw size={12} className={isScanning ? s.spinning : undefined} aria-hidden="true" />
                            {isScanning ? '扫描中…' : '扫描并获取指纹'}
                          </button>
                        </div>

                        {editingHost?.hostKeyFingerprint && !scanResult && draft.knownHostKey === undefined && (
                          <p className={s.helpText}>
                            当前已固定指纹：<code className={s.mono}>{editingHost.hostKeyFingerprint}</code>（留空保持不变，重新扫描可更新）。
                          </p>
                        )}

                        {scanResult && (
                          <div className={s.fingerprintList}>
                            {scanResult.keys.map((item) => (
                              <div key={item.fingerprint}>
                                <strong>{item.keyType}</strong>
                                <code>{item.fingerprint}</code>
                              </div>
                            ))}
                          </div>
                        )}

                        <textarea
                          className={`u5-textarea ${s.mono}`}
                          rows={3}
                          spellCheck={false}
                          placeholder={editingHost?.hasKnownHostKey
                            ? '已保存主机公钥，留空保持不变；粘贴新公钥或点击「扫描并获取指纹」可替换'
                            : '点击右上角「扫描并获取指纹」自动填充，或粘贴 ssh-keyscan / 公钥行（如 ssh-ed25519 AAAA...）'}
                          value={draft.knownHostKey ?? ''}
                          onChange={(event) => setDraft({ ...draft, knownHostKey: event.target.value })}
                        />
                      </div>
                    </>
                  )}

                  <div className={s.inlineFlags}>
                    <label>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.sudoDocker)}
                        onChange={(event) => setDraft({ ...draft, sudoDocker: event.target.checked })}
                      />
                      Docker 命令使用 <code>sudo -n docker</code>（飞牛/非 docker 组账号常用）
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.sudoSmart)}
                        onChange={(event) => setDraft({ ...draft, sudoSmart: event.target.checked })}
                      />
                      SMART 健康检测使用 <code>sudo -n smartctl</code>（只读）
                    </label>
                  </div>
                </section>
              )}

              {draft.transport === 'proxmox' && (
                <section className={`u5-tile-soft ${s.subPanel}`}>
                  <h2 className="u5-sec-title">Proxmox VE 只读 API 配置</h2>
                  <label className={s.field}>
                    <span>VM / LXC 编号（可选）</span>
                    <input
                      className={`u5-input ${s.mono}`}
                      type="number"
                      min={100}
                      max={999999999}
                      placeholder="留空监测整个集群"
                      value={draft.proxmoxGuestId ?? ''}
                      onChange={(event) => {
                        const id = event.target.value;
                        setDraft({
                          ...draft,
                          proxmoxGuestId: id ? Number(id) : undefined,
                          capabilities: id ? { metrics: true, drive: false, docker: false } : draft.capabilities,
                        });
                      }}
                    />
                  </label>
                  <label className={s.singleCheck}>
                    <input
                      type="checkbox"
                      checked={Boolean(draft.useEnvProxmox)}
                      onChange={(event) => setDraft({ ...draft, useEnvProxmox: event.target.checked })}
                    />
                    复用全局后台设置中的 <code>PROXMOX_URL</code> / <code>PROXMOX_TOKEN_ID</code> / <code>PROXMOX_TOKEN_SECRET</code>
                  </label>
                  {!draft.useEnvProxmox && (
                    <div className={s.formGrid}>
                      <label className={s.field}>
                        <span>Proxmox API 地址 *</span>
                        <input
                          className={`u5-input ${s.mono}`}
                          required
                          type="url"
                          placeholder="https://192.0.2.17:8006"
                          value={draft.apiUrl ?? ''}
                          onChange={(event) => setDraft({ ...draft, apiUrl: event.target.value })}
                        />
                      </label>
                      <label className={s.field}>
                        <span>Token ID *</span>
                        <input
                          className={`u5-input ${s.mono}`}
                          required
                          placeholder="homeops@pve!readonly"
                          value={draft.proxmoxTokenId ?? ''}
                          onChange={(event) => setDraft({ ...draft, proxmoxTokenId: event.target.value })}
                        />
                      </label>
                      <label className={`${s.field} ${s.fieldWide}`}>
                        <span>
                          Token Secret（仅写入，不回传）
                          {editingHost?.hasProxmoxTokenSecret && <span className={`u5-badge ${s.badgeOk}`}>已安全保存</span>}
                        </span>
                        <input
                          className={`u5-input ${s.mono}`}
                          type="password"
                          autoComplete="new-password"
                          placeholder={editingHost?.hasProxmoxTokenSecret ? '留空保持原 Secret 不变' : '输入只读 API Token Secret'}
                          value={draft.proxmoxTokenSecret ?? ''}
                          onChange={(event) => setDraft({ ...draft, proxmoxTokenSecret: event.target.value })}
                        />
                      </label>
                    </div>
                  )}
                  <label className={s.singleCheck}>
                    <input
                      type="checkbox"
                      checked={draft.tlsInsecure !== false}
                      onChange={(event) => setDraft({ ...draft, tlsInsecure: event.target.checked })}
                    />
                    允许内网自签名 HTTPS 证书
                  </label>
                </section>
              )}

              {draft.transport === 'openwrt' && (
                <section className={`u5-tile-soft ${s.subPanel}`}>
                  <h2 className="u5-sec-title">OpenWrt ubus 复用</h2>
                  <p className={s.helpText}>
                    直接复用 NetDash 已配置的 OpenWrt 地址与凭据读取路由系统负载、CPU、内存与芯片温度，无需重复填写密码。
                  </p>
                </section>
              )}

              {draft.transport === 'local' && (
                <section className={`u5-tile-soft ${s.subPanel}`}>
                  <h2 className="u5-sec-title">本机只读采集</h2>
                  <p className={s.helpText}>
                    采集 HomeOps 所在环境的指标。使用容器部署时，本机指容器自身。关联的主机标签为 IP 地址时，仅在拥有该地址的实例上执行本机操作。访问其他主机请使用 SSH。
                  </p>
                </section>
              )}

              {testResult && (
                <div className={testResult.ok ? 'u5-alert u5-alert-ok' : 'u5-alert u5-alert-bad'} role="status">
                  <span>
                    {testResult.message}（{testResult.latencyMs} ms{testResult.os ? ` · ${testResult.os}` : ''}）
                  </span>
                </div>
              )}
            </form>
          )}
        </div>

        <footer className={s.dialogFooter}>
          {view === 'form' ? (
            <>
              <button
                type="button"
                className="u5-btn u5-btn-secondary"
                disabled={isScanning || isSaving}
                onClick={() => {
                  setError('');
                  setTestResult(null);
                  setView('list');
                }}
              >
                返回列表
              </button>
              {!enrolling && (
                <button
                  type="button"
                  className="u5-btn u5-btn-secondary"
                  disabled={isTesting}
                  onClick={() => void handleTestDraft()}
                >
                  <PlugZap size={13} aria-hidden="true" />
                  {isTesting ? '连接测试中…' : '测试连接'}
                </button>
              )}
              <button
                type="submit"
                form="infra-host-form"
                className="u5-btn u5-btn-primary"
                disabled={isSaving || !canEdit || (enrolling && (!enrollment || !fingerprintChecked))}
              >
                {isSaving ? '保存中…' : enrolling ? '验证并接入' : editingHost ? '保存修改' : '确认新增'}
              </button>
            </>
          ) : (
            <button type="button" className="u5-btn u5-btn-secondary" onClick={onClose}>
              完成
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}
