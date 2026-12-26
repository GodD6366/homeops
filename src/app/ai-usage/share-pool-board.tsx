'use client';

import { useCallback, useEffect, useState } from 'react';

import UiButton from '@/app/components/UiButton';
import UiSelect from '@/app/components/UiSelect';
import CutCornerPanel from '@/app/components/CutCornerPanel';
import styles from '@/app/ai-usage/ai-usage-management.module.css';
import { DEFAULT_VEHICLE_ENERGY_TYPE } from '@/app/types/ai-usage.type';
import type { VehicleEnergyType } from '@/app/types/ai-usage.type';
import type { AiUsageManagedKey, AiUsageVehicle } from '@/app/types/ai-usage-management.type';

interface SharePool {
  id: string;
  name: string;
}

interface AccountRow {
  rowKey: string;
  id: string;
  groupName: string;
  energyType: VehicleEnergyType;
  poolId: string;
}

/** Key 页上的共享池：创建池、把车加进去、调整借车阈值，保存后立刻影响换车。 */
export default function SharePoolBoard({ vehicles, keys, onSaved, onAuthExpired }: {
  vehicles: AiUsageVehicle[];
  keys: AiUsageManagedKey[];
  onSaved: () => void;
  onAuthExpired: () => void;
}) {
  const [pools, setPools] = useState<SharePool[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [threshold, setThreshold] = useState('5');
  const [draft, setDraft] = useState('');
  const [savedMark, setSavedMark] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/v1/admin/ai-usage/settings', { cache: 'no-store' });
      if (response.status === 401 || response.status === 403) { onAuthExpired(); throw new Error('登录已失效或没有管理权限'); }
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '读取共享池失败');
      const config = json.data.config as { autoSwitchThresholdPercent?: number; sharePools?: SharePool[]; accounts: Array<{ id: number; groupName: string; energyType?: VehicleEnergyType; poolId?: string | null }> };
      const nextPools = config.sharePools ?? [];
      const nextAccounts = config.accounts.map((account, index) => ({
        rowKey: `${account.id}-${index}`,
        id: String(account.id),
        groupName: account.groupName,
        energyType: account.energyType ?? DEFAULT_VEHICLE_ENERGY_TYPE,
        poolId: account.poolId ?? '',
      }));
      setPools(nextPools);
      setAccounts(nextAccounts);
      setThreshold(String(config.autoSwitchThresholdPercent ?? 5));
      setSavedMark(JSON.stringify({ pools: nextPools, accounts: nextAccounts.map((account) => account.poolId), threshold: config.autoSwitchThresholdPercent ?? 5 }));
      setReady(true);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取共享池失败');
    }
  }, [onAuthExpired]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 挂载后读取共享池配置。
    void load();
  }, [load]);

  const dirty = ready && savedMark !== JSON.stringify({ pools, accounts: accounts.map((account) => account.poolId), threshold: Number(threshold) });
  const vehicleOf = (account: AccountRow) => vehicles.find((vehicle) => vehicle.accountId === Number(account.id) && vehicle.name === account.groupName);
  const formatRemaining = (account: AccountRow) => {
    const remaining = vehicleOf(account)?.remaining;
    return remaining === null || remaining === undefined ? '额度未知' : `${remaining.toFixed(0)}%`;
  };
  const keyCount = (account: AccountRow) => keys.filter((key) => key.homeGroupId === vehicleOf(account)?.groupId).length;

  function assign(rowKey: string, poolId: string) {
    setAccounts((current) => current.map((account) => account.rowKey === rowKey ? { ...account, poolId } : account));
    setNotice('');
  }

  function createPool() {
    const name = draft.trim();
    if (!name) { setError('请先填写共享池名称'); return; }
    if (name.length > 24) { setError('共享池名称最多 24 个字'); return; }
    if (pools.some((pool) => pool.name.trim() === name)) { setError(`已经有名为「${name}」的共享池`); return; }
    if (pools.length >= 20) { setError('共享池最多 20 个'); return; }
    setPools((current) => [...current, { id: crypto.randomUUID(), name }]);
    setDraft('');
    setError('');
  }

  function removePool(id: string) {
    setPools((current) => current.filter((pool) => pool.id !== id));
    setAccounts((current) => current.map((account) => account.poolId === id ? { ...account, poolId: '' } : account));
  }

  async function save() {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const autoSwitchThresholdPercent = Number(threshold);
      if (!threshold.trim() || !Number.isFinite(autoSwitchThresholdPercent) || autoSwitchThresholdPercent < 0 || autoSwitchThresholdPercent > 100) throw new Error('借车阈值请输入 0 到 100');
      const names = new Set<string>();
      const sharePools = pools.map((pool) => {
        const name = pool.name.trim();
        if (!name || name.length > 24) throw new Error('共享池名称需要 1 到 24 个字');
        if (names.has(name)) throw new Error(`共享池「${name}」重复`);
        names.add(name);
        return { id: pool.id, name };
      });
      const poolIds = new Set(sharePools.map((pool) => pool.id));
      const bodyAccounts = accounts.map((account) => {
        if (account.poolId && !poolIds.has(account.poolId)) throw new Error(`「${account.groupName}」加入了不存在的共享池`);
        return { id: Number(account.id), groupName: account.groupName, energyType: account.energyType, poolId: account.poolId || null };
      });
      const response = await fetch('/api/v1/admin/ai-usage/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sharePools, accounts: bodyAccounts, autoSwitchThresholdPercent }),
      });
      if (response.status === 401 || response.status === 403) { onAuthExpired(); throw new Error('登录已失效或没有管理权限'); }
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '保存共享池失败');
      setNotice('共享池已保存');
      await load();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存共享池失败');
    } finally { setBusy(false); }
  }

  const unassigned = accounts.filter((account) => !account.poolId);
  const summary = !ready
    ? '读取中…'
    : pools.length === 0
      ? '还没有共享池，展开创建'
      : `${pools.map((pool) => `${pool.name || '未命名'} ${accounts.filter((account) => account.poolId === pool.id).length} 辆`).join(' · ')}${unassigned.length ? ` · 未加入 ${unassigned.length} 辆` : ''} · 阈值 ${threshold}%`;
  return <CutCornerPanel className={styles.poolBoard} aria-label="共享池">
    <div className={styles.poolBoardHead}>
      <div>
        <h2><UiButton variant="outline" aria-expanded={open} onClick={() => setOpen((value) => !value)}>共享池 {open ? '▾' : '▸'}</UiButton></h2>
        <p>{open ? '把车加进同一个池，这些车才能互相借。移出或删池后，借出的 Key 会尽快回原车。' : summary}{dirty && !open ? ' · 有未保存的修改' : ''}</p>
      </div>
      {open && <label className={styles.threshold}>借车阈值
        <input aria-label="自动借车阈值" type="number" min="0" max="100" step="0.1" inputMode="decimal" value={threshold} onChange={(event) => setThreshold(event.target.value)} />
        <span>%</span>
      </label>}
    </div>
    {open && <>
      <div className={styles.poolCreate}>
        <input aria-label="新共享池名称" maxLength={24} placeholder="例如：家庭" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); createPool(); } }} />
        <UiButton variant="outline" onClick={createPool} disabled={!ready || busy}>创建共享池</UiButton>
      </div>
      {pools.length === 0 ? <p className={styles.poolEmpty}>还没有共享池。创建后把车加进来，Key 才能跨车借用。</p> : <div className={styles.poolList}>{pools.map((pool) => {
        const members = accounts.filter((account) => account.poolId === pool.id);
        const candidates = accounts.filter((account) => account.poolId !== pool.id);
        return <article key={pool.id} className={styles.poolCard} aria-label={`共享池 ${pool.name || '未命名'}`}>
          <div className={styles.poolCardHead}>
            <input aria-label={`${pool.name || '未命名共享池'}的名称`} maxLength={24} value={pool.name} onChange={(event) => setPools((current) => current.map((item) => item.id === pool.id ? { ...item, name: event.target.value } : item))} />
            <span>{members.length} 辆</span>
            <UiButton variant="danger" compact onClick={() => removePool(pool.id)}>删除</UiButton>
          </div>
          <div className={styles.chips}>
            {members.length === 0 && <span className={styles.poolEmptyInline}>这个池还没有车。</span>}
            {members.map((account) => <button type="button" key={account.rowKey} className={styles.chip} onClick={() => assign(account.rowKey, '')} aria-label={`把${account.groupName}移出${pool.name || '共享池'}`}>{account.groupName}<small>{formatRemaining(account)} · {keyCount(account)} 把 Key</small><span aria-hidden="true"> ×</span></button>)}
            {candidates.length > 0 && <UiSelect dashed className={styles.chipSelect} ariaLabel={`把车辆加入${pool.name || '共享池'}`} value="" placeholder="加入车辆…"
              options={candidates.map((account) => ({ value: account.rowKey, label: `${account.groupName}${account.poolId ? '（从其他池移入）' : ''} · ${formatRemaining(account)}` }))}
              onChange={(rowKey) => assign(rowKey, pool.id)} />}
          </div>
          {members.length < 2 && <p className={styles.poolWarn}>至少两辆车才能互相借。</p>}
        </article>;
      })}</div>}
      {unassigned.length > 0 && <p className={styles.poolAside}>未加入，不能借出也不能借入：{unassigned.map((account) => `${account.groupName} ${formatRemaining(account)}`).join('、')}</p>}
      <div className={styles.poolSave}>
        <UiButton variant="outline" onClick={() => void save()} disabled={!ready || busy || !dirty}>{busy ? '保存中…' : '保存共享池'}</UiButton>
        <span>{dirty ? '有未保存的修改' : ready ? '已是当前配置' : '正在读取…'}</span>
      </div>
    </>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
  </CutCornerPanel>;
}
