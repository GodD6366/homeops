'use client';

import { useCallback, useEffect, useState } from 'react';

import UiButton from '@/app/components/UiButton';
import CutCornerPanel from '@/app/components/CutCornerPanel';
import styles from '@/app/ai-usage/ai-usage-management.module.css';

/** IP 分组页上的过滤规则。只提交 ignoredIps，不改共享池和车辆。 */
export default function IpFilterEditor({ onSaved, onAuthExpired }: {
  onSaved: () => void;
  onAuthExpired: () => void;
}) {
  const [text, setText] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/v1/admin/ai-usage/settings', { cache: 'no-store' });
      if (response.status === 401 || response.status === 403) { onAuthExpired(); throw new Error('登录已失效或没有管理权限'); }
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '读取过滤规则失败');
      const lines = ((json.data.config.ignoredIps ?? []) as string[]).join('\n');
      setText(lines);
      setSaved(lines);
      setReady(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取过滤规则失败');
    }
  }, [onAuthExpired]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 挂载后读取 IP 过滤规则。
    void load();
  }, [load]);

  async function save() {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const ignoredIps = text.split(/[\n,]/).map((value) => value.trim()).filter(Boolean);
      const response = await fetch('/api/v1/admin/ai-usage/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ignoredIps }),
      });
      if (response.status === 401 || response.status === 403) { onAuthExpired(); throw new Error('登录已失效或没有管理权限'); }
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '保存过滤规则失败');
      setNotice('过滤规则已保存');
      await load();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存过滤规则失败');
    } finally { setBusy(false); }
  }

  const dirty = ready && text !== saved;
  return <CutCornerPanel className={styles.ipFilter} aria-label="IP 分组过滤">
    <div>
      <h2>IP 分组过滤</h2>
      <p>每行一个，也支持逗号分隔。可填单个 IP 或 CIDR，例如 203.0.113.10 或 203.0.113.0/24。命中的 IP 不会出现在下面的分组里。</p>
    </div>
    <textarea value={text} onChange={(event) => setText(event.target.value)} rows={4} spellCheck={false} placeholder={'203.0.113.10\n203.0.113.0/24'} aria-label="IP 分组过滤规则" />
    <div className={styles.poolSave}>
      <UiButton variant="outline" onClick={() => void save()} disabled={!ready || busy || !dirty}>{busy ? '保存中…' : '保存过滤规则'}</UiButton>
      <span>{dirty ? '有未保存的修改' : ready ? '已是当前规则' : '正在读取…'}</span>
    </div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
  </CutCornerPanel>;
}
