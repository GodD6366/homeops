'use client';

import { RefreshCw, ShieldPlus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import styles from './backups-manager.module.css';

interface BackupItem {
  id: string;
  sizeBytes: number;
  createdAt: number;
}

interface UploadResult {
  succeeded: string[];
  failed: Array<{ kind: string; error: string }>;
}

interface WebdavConfig {
  baseUrl: string | null;
  username: string | null;
  path: string | null;
  hasPassword: boolean;
  source: 'db' | 'env' | null;
}

const SOURCE_LABEL: Record<string, string> = {
  db: '已保存到数据库',
  env: '来自环境变量',
  null: '未配置',
};

export default function BackupsManager() {
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [encryptionRequired, setEncryptionRequired] = useState(true);
  const [webdav, setWebdav] = useState<WebdavConfig | null>(null);
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [retainInput, setRetainInput] = useState('30');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [savingTargets, setSavingTargets] = useState(false);
  const [savingRetention, setSavingRetention] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [selected, setSelected] = useState('');

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const [backupsRes, targetsRes, retentionRes] = await Promise.all([
        fetch('/api/v1/admin/backups', { cache: 'no-store' }),
        fetch('/api/v1/admin/backups/targets', { cache: 'no-store' }),
        fetch('/api/v1/admin/backups/retention', { cache: 'no-store' }),
      ]);
      const backupsJson = await backupsRes.json();
      if (!backupsRes.ok) throw new Error(backupsJson?.error?.message ?? '读取失败');
      setBackups(backupsJson.data.backups);
      setEncryptionRequired(backupsJson.data.encryptionRequired);

      const targetsJson = await targetsRes.json();
      if (!targetsRes.ok) throw new Error(targetsJson?.error?.message ?? '读取目标失败');
      const config = targetsJson.data.config.webdav as WebdavConfig;
      setWebdav(config);
      setBaseUrlInput(config.baseUrl ?? '');
      setUsernameInput(config.username ?? '');
      setPasswordInput('');
      setPathInput(config.path ?? '');

      const retentionJson = await retentionRes.json();
      if (!retentionRes.ok) throw new Error(retentionJson?.error?.message ?? '读取保留配置失败');
      setRetainInput(String(retentionJson.data.retainCount));
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取备份失败');
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 数据加载（异步 setState）
    void load();
  }, [load]);

  async function saveTargets() {
    setSavingTargets(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/v1/admin/backups/targets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webdav: {
            baseUrl: baseUrlInput,
            username: usernameInput,
            password: passwordInput,
            path: pathInput,
          },
        }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '保存失败');
      setNotice(json.data.message);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存目标失败');
    } finally {
      setSavingTargets(false);
    }
  }

  async function saveRetention() {
    const count = Number(retainInput);
    if (!Number.isInteger(count) || count < 1 || count > 100) {
      setError('保留版本数必须是 1-100 的整数');
      return;
    }
    setSavingRetention(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/v1/admin/backups/retention', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retainCount: count }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '保存失败');
      setNotice(json.data.message);
      setRetainInput(String(json.data.retainCount));
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存保留配置失败');
    } finally {
      setSavingRetention(false);
    }
  }

  async function createBackup() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/v1/admin/backups', { method: 'POST' });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '备份失败');
      const upload = json.data.upload as UploadResult | undefined;
      const failedText = upload?.failed?.length
        ? `\n上传失败：${upload.failed.map((item) => `${item.kind} — ${item.error}`).join('\n')}`
        : '';
      setNotice(`${json.data.message}${failedText}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '备份失败');
    } finally {
      setBusy(false);
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  }

  function toggleSelectAll() {
    setSelectedIds((prev) => (prev.length === backups.length && backups.length > 0 ? [] : backups.map((b) => b.id)));
  }

  async function deleteBackup(ids: string[]) {
    const target = ids.length === 1 ? `备份 ${ids[0]}` : `选中的 ${ids.length} 份备份`;
    if (!window.confirm(`确定删除${target}？此操作不可恢复。`)) return;
    setDeleting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(`/api/v1/admin/backups?backupId=${encodeURIComponent(ids.join(','))}`, { method: 'DELETE' });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '删除失败');
      setNotice(json.data.message);
      setSelectedIds([]);
      if (selected && ids.includes(selected)) setSelected('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  }

  async function generateRestoreCommand(targetId = selected) {
    setError('');
    setNotice('');
    if (!targetId) {
      setError('请先选择一个备份');
      return;
    }
    try {
      const response = await fetch('/api/v1/admin/backups/restore-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ backupId: targetId }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '创建失败');
      setNotice(`在服务器上执行（15 分钟内、单次使用）：\n${json.data.command}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建恢复任务失败');
    }
  }

  const allSelected = backups.length > 0 && selectedIds.length === backups.length;

  return (
    <AdminConsoleShell
      eyebrow="ADMIN / BACKUP"
      title="备份与恢复"
      description="强制使用 BACKUP_ENCRYPTION_KEY 加密（.msbackup 逻辑归档），页面仅生成单次恢复命令"
      actions={
        <>
          <button
            type="button"
            onClick={() => void load()}
            disabled={refreshing || busy}
            className="u5-btn u5-btn-secondary"
          >
            <RefreshCw size={13} aria-hidden="true" />
            刷新
          </button>
          <button
            type="button"
            onClick={() => void createBackup()}
            disabled={busy || !encryptionRequired}
            className="u5-btn u5-btn-primary"
          >
            <ShieldPlus size={13} aria-hidden="true" />
            {busy ? '备份中…' : '立即创建备份'}
          </button>
        </>
      }
    >
      <div className={styles.page}>
        {!encryptionRequired && (
          <div className="u5-alert u5-alert-warn" role="alert">
            高风险：未配置 BACKUP_ENCRYPTION_KEY，备份功能不可用（所有备份强制加密）。
          </div>
        )}
        {error && <div className="u5-alert u5-alert-bad" role="alert">{error}</div>}
        {notice && (
          <div className="u5-alert u5-alert-ok" role="status">
            <pre className={styles.noticePre}>{notice}</pre>
          </div>
        )}

        {/* WebDAV 远端目标配置 */}
        <section className={`u5-panel ${styles.panel}`} aria-labelledby="backup-targets">
          <div className={styles.panelHead}>
            <div className={styles.panelHeadLeft}>
              <h2 id="backup-targets" className="u5-sec-title">WebDAV 远端配置</h2>
              <span className={`u5-badge ${webdav?.source ? styles.badgeOk : styles.badgeMuted}`}>
                {SOURCE_LABEL[webdav?.source ?? 'null']}
              </span>
            </div>
            <span className={`u5-badge u5-mono ${styles.badgeMuted}`}>.msbackup 加密上传</span>
          </div>

          <div className={styles.targetsGrid}>
            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="webdav-url" className={styles.label}>WebDAV URL</label>
              <input
                id="webdav-url"
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder="https://192.0.2.12:5005"
                value={baseUrlInput}
                onChange={(event) => setBaseUrlInput(event.target.value)}
                className="u5-input u5-mono"
              />
              <span className={styles.hint}>服务地址（协议 + 主机），不含账号、密码与路径</span>
            </div>

            <div className={styles.field}>
              <label htmlFor="webdav-user" className={styles.label}>用户名</label>
              <input
                id="webdav-user"
                type="text"
                spellCheck={false}
                autoComplete="username"
                placeholder="api"
                value={usernameInput}
                onChange={(event) => setUsernameInput(event.target.value)}
                className="u5-input"
              />
            </div>

            <div className={styles.field}>
              <label htmlFor="webdav-pass" className={styles.label}>密码</label>
              <input
                id="webdav-pass"
                type="password"
                autoComplete="new-password"
                placeholder={webdav?.hasPassword ? '已保存（留空则不修改）' : '输入密码'}
                value={passwordInput}
                onChange={(event) => setPasswordInput(event.target.value)}
                className="u5-input"
              />
            </div>

            <div className={`${styles.field} ${styles.fieldFull}`}>
              <label htmlFor="webdav-path" className={styles.label}>远程路径</label>
              <input
                id="webdav-path"
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder="/Backup/HomeOps"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                className="u5-input u5-mono"
              />
              <span className={styles.hint}>远端目录（需已存在，如 /Backup/HomeOps），上传文件均为加密后的 .msbackup</span>
            </div>

            <div className={styles.fieldActions}>
              <button
                type="button"
                onClick={() => void saveTargets()}
                disabled={savingTargets}
                className="u5-btn u5-btn-primary"
              >
                {savingTargets ? '保存中…' : '保存远端配置'}
              </button>
            </div>
          </div>
        </section>

        {/* 版本保留与恢复命令 */}
        <div className={styles.twoCol}>
          <section className={`u5-panel ${styles.panel}`} aria-labelledby="backup-retention">
            <div className={styles.panelHead}>
              <h2 id="backup-retention" className="u5-sec-title">版本保留策略</h2>
              <span className={`u5-badge u5-mono ${styles.badgeMuted}`}>1 - 100 份</span>
            </div>
            <div className={styles.inlineRow}>
              <div className={`${styles.field} ${styles.retainField}`}>
                <label htmlFor="retain-count" className={styles.label}>保留版本数</label>
                <input
                  id="retain-count"
                  type="number"
                  min={1}
                  max={100}
                  value={retainInput}
                  onChange={(event) => setRetainInput(event.target.value)}
                  className="u5-input u5-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => void saveRetention()}
                disabled={savingRetention}
                className="u5-btn u5-btn-secondary"
              >
                {savingRetention ? '保存中…' : '保存'}
              </button>
            </div>
            <span className={styles.hint}>
              保留最近 N 份加密备份，超出部分在下次创建备份时自动清理（默认 30）。
            </span>
          </section>

          <section className={`u5-panel ${styles.panel}`} aria-labelledby="backup-ops">
            <div className={styles.panelHead}>
              <h2 id="backup-ops" className="u5-sec-title">生成恢复命令</h2>
              <span className={`u5-badge u5-mono ${styles.badgeBlue}`}>15 分钟单次有效</span>
            </div>
            <div className={styles.inlineRow}>
              <select
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
                className={`u5-select ${styles.selectGrow}`}
                aria-label="选择备份"
              >
                <option value="">选择本地备份快照…</option>
                {backups.map((backup) => (
                  <option key={backup.id} value={backup.id}>
                    {new Date(backup.createdAt).toLocaleString()} · {(backup.sizeBytes / 1024).toFixed(0)} KB
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void generateRestoreCommand()}
                disabled={!selected}
                className="u5-btn u5-btn-secondary"
              >
                生成命令
              </button>
            </div>
            <span className={styles.hint}>
              页面不直接覆盖线上数据库，请将生成的命令复制到服务器终端执行。
            </span>
          </section>
        </div>

        {/* 本地备份快照表 */}
        <section className={`u5-panel ${styles.panel}`} aria-labelledby="backup-list">
          <div className={styles.panelHead}>
            <div className={styles.panelHeadLeft}>
              <h2 id="backup-list" className="u5-sec-title">本地备份快照</h2>
              <span className={`u5-badge u5-mono ${styles.badgeMuted}`}>
                {backups.length} 份 · 保留 {retainInput || '—'} 份
              </span>
            </div>
            <button
              type="button"
              onClick={() => void deleteBackup(selectedIds)}
              disabled={selectedIds.length === 0 || deleting}
              className="u5-btn u5-btn-danger"
            >
              {deleting ? '删除中…' : `删除所选（${selectedIds.length}）`}
            </button>
          </div>

          {backups.length === 0 ? (
            <div className={styles.empty}>暂无本地备份快照，点击右上角「立即创建备份」生成第一份加密归档。</div>
          ) : (
            <div className={styles.tableWrap}>
              <table className="u5-table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        onChange={toggleSelectAll}
                        className={styles.checkbox}
                        aria-label="全选本地备份"
                      />
                    </th>
                    <th>快照 ID</th>
                    <th>创建时间</th>
                    <th>归档大小</th>
                    <th className={styles.actionsCol}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {backups.map((backup) => (
                    <tr key={backup.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(backup.id)}
                          onChange={() => toggleSelect(backup.id)}
                          className={styles.checkbox}
                          aria-label={`选择备份 ${backup.id}`}
                        />
                      </td>
                      <td className={styles.idCell}>{backup.id}</td>
                      <td className={`u5-mono ${styles.metaCell}`}>
                        {new Date(backup.createdAt).toLocaleString()}
                      </td>
                      <td className={`u5-mono ${styles.metaCell}`}>
                        {(backup.sizeBytes / 1024).toFixed(0)} KB
                      </td>
                      <td className={styles.actionsCol}>
                        <div className={styles.rowActions}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelected(backup.id);
                              void generateRestoreCommand(backup.id);
                            }}
                            className="u5-btn u5-btn-secondary"
                          >
                            恢复命令
                          </button>
                          <button
                            type="button"
                            onClick={() => void deleteBackup([backup.id])}
                            disabled={deleting}
                            className="u5-btn u5-btn-danger"
                          >
                            删除
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </AdminConsoleShell>
  );
}
