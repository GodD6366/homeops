'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, RefreshCw, Settings2 } from 'lucide-react';

import AiUsageConfig from '@/app/admin/ai-usage-config';
import UiButton from '@/app/components/UiButton';
import UiSelect from '@/app/components/UiSelect';
import CutCornerPanel from '@/app/components/CutCornerPanel';
import IpFilterEditor from '@/app/ai-usage/ip-filter-editor';
import SharePoolBoard from '@/app/ai-usage/share-pool-board';
import theme from '@/app/ai-usage/ai-usage.module.css';
import styles from '@/app/ai-usage/ai-usage-management.module.css';
import { homeChangeHint } from '@/app/ai-usage/home-policy';
import { sameSharePool } from '@/app/ai-usage/share-pool';
import type { AiUsageIpGroup, AiUsageManagedKey, AiUsageManagementData, AiUsageVehicle } from '@/app/types/ai-usage-management.type';

const STATE_LABELS: Record<string, string> = { idle: '手动', locked: '锁定', returning: '待回', watching: '监控', waiting: '等待', pending: '核实', success: '完成', paused: '暂停', error: '失败' };

export default function AiUsageManagement({ account }: { account?: string }) {
  const [tab, setTab] = useState<'keys' | 'ips' | 'config'>('keys');
  const [data, setData] = useState<AiUsageManagementData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [homeGroup, setHomeGroup] = useState('');
  const [poolFilter, setPoolFilter] = useState('');
  const alive = useRef(true);
  const blocked = useRef(false);
  const pending = useRef(false);
  const listRequest = useRef(0);
  const accountQuery = account ? `account=${encodeURIComponent(account)}` : '';
  const dashboardUrl = `/public/ai-usage${accountQuery ? `?${accountQuery}` : ''}`;
  const settingsUrl = `/public/ai-usage?view=settings${accountQuery ? `&${accountQuery}` : ''}`;

  const expire = useCallback(() => { blocked.current = true; setExpired(true); setData(null); }, []);
  const load = useCallback(async () => {
    const generation = ++listRequest.current;
    try {
      const response = await fetch('/api/v1/admin/ai-usage/keys', { cache: 'no-store' });
      if (!alive.current || blocked.current || generation !== listRequest.current) return;
      if (response.status === 401 || response.status === 403) { expire(); return; }
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? '读取 Key 列表失败');
      if (alive.current && !blocked.current && generation === listRequest.current) { setData(body.data); setError(''); }
    } catch (error) { if (alive.current && !blocked.current) setError(error instanceof Error ? error.message : '网络异常'); }
    finally { if (alive.current) setLoading(false); }
  }, [expire]);

  useEffect(() => {
    alive.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 挂载后异步读取远端管理数据。
    void load();
    const timer = setInterval(() => { if (!blocked.current && !pending.current && document.visibilityState === 'visible') void load(); }, 60_000);
    return () => { alive.current = false; clearInterval(timer); };
  }, [load]);

  async function mutate(id: number, action: 'policy' | 'switch', input: Record<string, unknown>) {
    if (!data || blocked.current || pending.current) return;
    pending.current = true;
    ++listRequest.current;
    setBusy(id); setNotice(''); setError('');
    try {
      const response = await fetch(`/api/v1/admin/ai-usage/keys/${id}/${action}`, {
        method: action === 'policy' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId: data.sourceId, ...input }),
      });
      if (response.status === 401 || response.status === 403) { expire(); return; }
      const result = await response.json();
      // 列表刷新先完成，避免随后覆盖本次操作错误。
      await load();
      if (!response.ok) throw new Error(result.error?.message ?? '操作失败');
      if (!blocked.current) setNotice(result.data.message);
    } catch (error) { if (!blocked.current) setError(error instanceof Error ? error.message : '网络异常，请刷新核实实际状态'); }
    finally { pending.current = false; setBusy(null); }
  }

  async function returnHome(items: AiUsageManagedKey[]) {
    if (!data || blocked.current || pending.current) return;
    const targets = items.filter((key) => key.homeGroupId !== null && key.currentGroupId !== null && key.currentGroupId !== key.homeGroupId);
    if (!targets.length) { setError(''); setNotice(items.some((key) => key.homeGroupId === null || key.currentGroupId === null) ? '车辆归属不完整，请刷新后再回车。' : '全部已在自己的车，无需回车。'); return; }
    pending.current = true;
    ++listRequest.current;
    setBusy(-1); setNotice(''); setError('');
    let succeeded = 0;
    const failures: string[] = [];
    try {
      for (const key of targets) {
        if (blocked.current || !alive.current) break;
        try {
          const response = await fetch(`/api/v1/admin/ai-usage/keys/${key.id}/switch`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sourceId: data.sourceId, targetGroupId: key.homeGroupId, expectedHomeGroupId: key.homeGroupId }),
          });
          if (response.status === 401 || response.status === 403) { expire(); break; }
          const result = await response.json();
          if (!response.ok) throw new Error(result.error?.message ?? '回车失败');
          succeeded++;
        } catch (error) { failures.push(`${key.name}：${error instanceof Error ? error.message : '网络异常，请核实归属'}`); }
      }
      await load();
      if (!blocked.current && alive.current) {
        setNotice(`已确认 ${succeeded} / ${targets.length} 个 Key 回到自己的车，自动借车已关闭。`);
        if (failures.length) setError(failures.join('；'));
      }
    } finally { pending.current = false; if (alive.current) setBusy(null); }
  }

  const threshold = data?.autoSwitchThresholdPercent ?? 5;
  const homeGroupKey = (id: number | null) => id === null ? 'unassigned' : String(id);
  const keysByHome = new Map<string, { id: string; name: string; keys: AiUsageManagedKey[] }>();
  // 以监控配置顺序展示原车；已删除的原车和未知原车也保留，避免 Key 消失。
  for (const vehicle of data?.vehicles ?? []) {
    const id = homeGroupKey(vehicle.groupId);
    if (!keysByHome.has(id)) keysByHome.set(id, { id, name: vehicle.name, keys: [] });
  }
  for (const key of data?.keys ?? []) {
    const id = homeGroupKey(key.homeGroupId);
    if (!keysByHome.has(id)) keysByHome.set(id, { id, name: key.homeGroupId === null ? '未设置原车' : `原车分组 #${key.homeGroupId}`, keys: [] });
    keysByHome.get(id)!.keys.push(key);
  }
  const homeGroups = [...keysByHome.values()];
  const poolSummaries = new Map<string, { id: string; name: string; cars: string[]; keys: number }>();
  let unpooledKeys = 0;
  for (const entry of homeGroups) {
    const vehicle = data?.vehicles.find((item) => String(item.groupId) === entry.id);
    if (!vehicle?.poolId) {
      unpooledKeys += entry.keys.length;
      continue;
    }
    const summary = poolSummaries.get(vehicle.poolId) ?? { id: vehicle.poolId, name: vehicle.poolName || '共享池', cars: [], keys: 0 };
    summary.cars.push(vehicle.name);
    summary.keys += entry.keys.length;
    poolSummaries.set(vehicle.poolId, summary);
  }
  const pools = [...poolSummaries.values()];
  const visibleGroups = homeGroups.filter((entry) => {
    if (homeGroup && entry.id !== homeGroup) return false;
    if (!poolFilter) return true;
    const vehicle = data?.vehicles.find((item) => String(item.groupId) === entry.id);
    return poolFilter === 'none' ? !vehicle?.poolId : vehicle?.poolId === poolFilter;
  }).map((entry) => ({
    ...entry,
    visibleKeys: entry.keys.filter((key) => `${key.name} ${key.id}`.toLowerCase().includes(query.trim().toLowerCase()) && (!group || key.currentGroupId === Number(group))),
  })).filter((entry) => entry.visibleKeys.length > 0);
  const visibleCount = visibleGroups.reduce((sum, entry) => sum + entry.visibleKeys.length, 0);
  const visibleKeys = visibleGroups.flatMap((entry) => entry.visibleKeys);
  const borrowedCount = visibleKeys.filter((key) => key.homeGroupId !== null && key.currentGroupId !== null && key.currentGroupId !== key.homeGroupId).length;
  return <div className={`${theme.noHover} ${theme.classicMode} ${styles.page}`}>
    <header className={styles.topbar}>
      <Link href={dashboardUrl} className={styles.brand}>◈ AIUSAGE <span>/ 管理配置</span></Link>
      <Link href={dashboardUrl} className={styles.back}><ArrowLeft size={16} />返回用量</Link>
    </header>
    <main className={styles.main}>
      <div className={styles.heading}><div><p className={styles.eyebrow}>AI USAGE / SETTINGS</p><h1>管理配置</h1><p>管理 Key 的车辆归属，让用量不足时的切换自动完成。</p></div><Settings2 size={28} /></div>
      {expired ? <section className={styles.empty}><h2>请重新登录</h2><p>登录已失效或没有管理权限，已停止管理操作。</p><Link href={`/login?next=${encodeURIComponent(settingsUrl)}`}>登录并返回配置</Link></section> : <>
        <nav className={styles.tabs} aria-label="管理配置分类">
          <button aria-current={tab === 'keys' ? 'page' : undefined} onClick={() => setTab('keys')}>Key 管理 <span>{data?.keys.length ?? '—'}</span></button>
          <button aria-current={tab === 'ips' ? 'page' : undefined} onClick={() => setTab('ips')}>IP 分组 <span>{data?.ipGroups.length ?? '—'}</span></button>
          <button aria-current={tab === 'config' ? 'page' : undefined} onClick={() => setTab('config')}>监控配置</button>
          <Link href="/ai-usage/history-migration" className={styles.tabLink}>历史迁移</Link>
        </nav>
        {tab === 'config' ? <div className={styles.config}><AiUsageConfig embedded onAuthExpired={expire} onSaved={() => void load()} /></div> : tab === 'ips' ? (
          <IpGroupsPanel groups={data?.ipGroups ?? []} vehicles={data?.vehicles ?? []} ignoredKeys={data?.ipGroupsIgnoredKeys ?? 0} loading={loading} error={error} onSaved={() => void load()} onAuthExpired={expire} />
        ) : <>
          <SharePoolBoard vehicles={data?.vehicles ?? []} keys={data?.keys ?? []} onSaved={() => void load()} onAuthExpired={expire} />
          <p className={styles.rule}>{threshold === 0 ? '耗尽才借' : `低于 ${threshold}% 向同池借`}。回原车或手动换车会关掉自动。</p>
          {data && !data.backgroundJobsEnabled && <p className={styles.warning}>当前环境的后台任务已关闭，自动策略不会执行。</p>}
          {data?.issues.map((issue) => <p className={styles.warning} key={issue}>{issue}</p>)}
          <div className={styles.homeFilters} role="group" aria-label="按共享池筛选">
            <span className={styles.filterLabel}>共享池</span>
            <button type="button" aria-pressed={!poolFilter} onClick={() => setPoolFilter('')}>全部<span>{data?.keys.length ?? 0}</span></button>
            {pools.map((pool) => <button type="button" key={pool.id} aria-pressed={poolFilter === pool.id} onClick={() => setPoolFilter(pool.id)}>{pool.name}<span>{pool.keys}</span></button>)}
            <button type="button" aria-pressed={poolFilter === 'none'} onClick={() => setPoolFilter('none')}>未加入<span>{unpooledKeys}</span></button>
          </div>
          <div className={styles.homeFilters} role="group" aria-label="按自己的车筛选">
            <span className={styles.filterLabel}>原车</span>
            <button type="button" aria-pressed={!homeGroup} onClick={() => setHomeGroup('')}>全部<span>{data?.keys.length ?? 0}</span></button>
            {homeGroups.map((entry) => <button type="button" key={entry.id} aria-pressed={homeGroup === entry.id} onClick={() => setHomeGroup(entry.id)}>{entry.name}<span>{entry.keys.length}</span></button>)}
          </div>
          <div className={styles.filters}>
            <input aria-label="搜索 Key" placeholder="搜索 Key 名称或 ID" value={query} onChange={(e) => setQuery(e.target.value)} />
            <UiSelect className={styles.filtersSelect} ariaLabel="筛选当前车" value={group} options={[{ value: '', label: '全部当前车' }, ...(data?.vehicles ?? []).map((vehicle) => ({ value: String(vehicle.groupId), label: vehicle.name }))]} onChange={setGroup} />
            <UiButton variant="outline" disabled={busy !== null || loading} onClick={() => { setLoading(true); void load(); }}><RefreshCw size={15} />{loading ? '读取中…' : '刷新'}</UiButton>
          </div>
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {notice && <p role="status" className={styles.notice}>{notice}</p>}
          <div className={styles.statsBar}>
            <div className={styles.stats} role="status">
              <span>{visibleCount}/{data?.keys.length ?? 0}</span>
              <span>借出 {data?.keys.filter((key) => key.homeGroupId !== null && key.currentGroupId !== null && key.currentGroupId !== key.homeGroupId).length ?? 0}</span>
              <span>在车 {data?.keys.filter((key) => key.homeGroupId !== null && key.currentGroupId === key.homeGroupId).length ?? 0}</span>
              <span>自动 {data?.keys.filter((key) => key.enabled).length ?? 0}</span>
              <span>暂停 {data?.keys.filter((key) => key.state === 'paused').length ?? 0}</span>
            </div>
            <UiButton variant="outline" disabled={busy !== null || loading || !borrowedCount} onClick={() => void returnHome(visibleKeys)}>一键回原车{borrowedCount ? ` ${borrowedCount}` : ''}</UiButton>
          </div>
          <div className={styles.groups} aria-busy={loading || busy !== null}>
            {visibleGroups.map((entry) => <section key={entry.id} className={styles.homeGroup} aria-labelledby={`home-group-${entry.id}`}>
              <header className={styles.groupHeading}>
                <h2 id={`home-group-${entry.id}`}>{entry.name} {(() => { const vehicle = data?.vehicles.find((item) => String(item.groupId) === entry.id); return vehicle ? <small className={`${styles.badge} ${vehicle.poolId ? styles.auto : ''}`}>{vehicle.poolName ?? '未共享'}{vehicle.remaining === null ? '' : ` ${vehicle.remaining.toFixed(0)}%`}</small> : null; })()}</h2>
                <span>{entry.visibleKeys.length} 把{entry.visibleKeys.some((key) => key.homeGroupId !== null && key.currentGroupId !== null && key.currentGroupId !== key.homeGroupId) ? ` · 借出 ${entry.visibleKeys.filter((key) => key.homeGroupId !== null && key.currentGroupId !== null && key.currentGroupId !== key.homeGroupId).length}` : ''}</span>
              </header>
              <div className={styles.list}>{entry.visibleKeys.map((key) => <KeyCard key={`${data!.sourceId}:${key.id}`} item={key} threshold={threshold} vehicles={data!.vehicles} disabled={busy !== null} busy={busy === key.id} mutate={mutate} returnHome={returnHome} />)}</div>
            </section>)}
            {!loading && !visibleCount && <div className={styles.empty}><h2>{data?.keys.length ? '没有匹配的 Key' : '暂无可管理的 Key'}</h2><p>{data?.keys.length ? '试试切换共享池、原车或当前车筛选，或清空搜索。' : '可在监控配置里检查数据源和车辆分组，共享池在本页上方。'}</p>{(homeGroup || group || query || poolFilter) && <button className={styles.resetFilters} onClick={() => { setHomeGroup(''); setGroup(''); setQuery(''); setPoolFilter(''); }}>清除筛选</button>}</div>}
          </div>
        </>}
      </>}
    </main>
  </div>;
}

function IpGroupsPanel({ groups, vehicles, ignoredKeys, loading, error, onSaved, onAuthExpired }: {
  groups: AiUsageIpGroup[];
  vehicles: AiUsageVehicle[];
  ignoredKeys: number;
  loading: boolean;
  error: string;
  onSaved: () => void;
  onAuthExpired: () => void;
}) {
  const keyCount = groups.reduce((sum, group) => sum + group.keys.length, 0);
  const formatTime = (value: number | null) => value === null ? '—' : new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  return <div className={styles.ipPanel} aria-busy={loading}>
    <IpFilterEditor onSaved={onSaved} onAuthExpired={onAuthExpired} />
    <p className={styles.resultCount} role="status">近 7 天按 Key 最近使用 IP 汇总 · {groups.length} 个 IP · {keyCount} 个 Key{ignoredKeys > 0 ? ` · 已过滤 ${ignoredKeys} 个 Key` : ''}</p>
    <p className={styles.ipHint}>同一个 IP 下出现多个 Key 会归为一组。只统计上游有最近使用 IP、且 7 天内用过的 Key。上面的规则保存后，命中的 IP 会从分组里消失。</p>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {loading && groups.length === 0
      ? <div className={styles.empty}><h2>正在读取 IP 记录…</h2><p>首次读取会按 Key 归属用户补齐最近使用 IP。</p></div>
      : groups.length === 0
        ? <div className={styles.empty}><h2>近 7 天没有可归组的 IP</h2><p>Key 需要在 sub2api 有最近使用 IP 记录（last_used_ip）并且 7 天内被使用过。</p></div>
        : <div className={styles.ipGroups}>{groups.map((group) => <section key={group.ip} className={styles.ipGroup} aria-labelledby={`ip-group-${group.ip}`}>
        <header className={styles.ipGroupHead}>
          <h2 id={`ip-group-${group.ip}`}>{group.ip}</h2>
          <span>{group.keys.length} 个 Key</span>
          <span>最近使用 {formatTime(group.lastUsedAt)}</span>
        </header>
        <div className={styles.ipKeyList}>
          {group.keys.map((key) => <div key={key.id} className={styles.ipKey}>
            <div className={styles.ipKeyName}><strong>{key.name}</strong><span>KEY #{key.id} · {key.status}</span></div>
            <span>{vehicles.find((vehicle) => vehicle.groupId === key.currentGroupId)?.name ?? '归属未知'}</span>
            <time>{formatTime(key.lastUsedAt)}</time>
          </div>)}
        </div>
      </section>)}</div>}
  </div>;
}

function KeyCard({ item, threshold, vehicles, disabled, busy, mutate, returnHome }: {
  returnHome: (items: AiUsageManagedKey[]) => Promise<void>;
  item: AiUsageManagedKey; threshold: number; vehicles: AiUsageVehicle[]; disabled: boolean; busy: boolean;
  mutate: (id: number, action: 'policy' | 'switch', input: Record<string, unknown>) => Promise<void>;
}) {
  const [home, setHome] = useState('');
  const [logOpen, setLogOpen] = useState(false);
  const current = vehicles.find((v) => v.groupId === item.currentGroupId);
  const original = vehicles.find((v) => v.groupId === item.homeGroupId);
  const homeInPool = Boolean(original?.poolId);
  const sharing = sameSharePool(original, current);
  const selectedHome = home ? Number(home) : item.homeGroupId;
  const options = vehicles.filter((v) => v.available && v.platform === current?.platform);
  const switchOptions = options.filter((v) => v.groupId !== current?.groupId && (v.groupId === item.homeGroupId || (sharing && sameSharePool(original, v))));
  const draft = vehicles.find((vehicle) => vehicle.groupId === selectedHome);
  const missing = item.currentGroupId === null || item.status !== 'active';
  const borrowed = item.homeGroupId !== null && item.currentGroupId !== null && item.currentGroupId !== item.homeGroupId;
  const low = current?.remaining !== null && current?.remaining !== undefined && (threshold === 0 ? current.remaining === 0 : current.remaining < threshold);
  const usedAt = item.lastUsedAt === null ? '' : new Date(item.lastUsedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  // 下拉选过别的原车，或还没确认过原车的 Key，才展开保存行。
  const homeDirty = draft !== undefined && draft.groupId !== item.homeGroupId;
  const homeOpen = homeDirty || !item.homeSaved;
  const saveHome = () => {
    if (selectedHome === null) return;
    const chosen = vehicles.find((vehicle) => vehicle.groupId === selectedHome);
    void mutate(item.id, 'policy', { homeGroupId: selectedHome, enabled: Boolean(chosen?.poolId) && item.enabled }).then(() => setHome(''));
  };
  return <article className={styles.opRow} data-borrowed={borrowed} data-low={low} title={item.message ?? undefined}>
    <div className={styles.opIdentity}>
      <h3>{item.name}</h3>
      <span className={`${styles.badge} ${borrowed ? styles.warnBadge : ''}`}>{borrowed ? '借' : '在'}</span>
      <span className={`${styles.badge} ${item.enabled && homeInPool ? styles.auto : ''}`}>{STATE_LABELS[item.state] ?? item.state}</span>
      {item.history.length > 0 && <button type="button" className={styles.logButton} aria-label={`${item.name} 的操作记录`} onClick={() => setLogOpen(true)}>记录 {item.history.length}</button>}
    </div>
    <p className={styles.opLine}><b className={low ? styles.low : ''}>{current?.name ?? '未知'}{current?.remaining === null || current?.remaining === undefined ? '' : ` ${current.remaining.toFixed(0)}%`}</b><span>→ {original?.name ?? '未设'}{item.homeSaved ? '' : '?'}</span></p>
    <p className={styles.meta}>#{item.id}{usedAt ? ` · ${usedAt}` : ''}{item.lastUsedIp ? ` · ${item.lastUsedIp}` : ''}</p>
    <div className={styles.opControls}>
      <div className={styles.opPair}>
        <UiButton compact variant="outline" disabled={disabled || !borrowed} onClick={() => void returnHome([item])}>{busy ? '…' : '回原车'}</UiButton>
        <UiButton compact variant="ghost" role="switch" aria-label={`${item.name} 自动借车`} aria-checked={item.enabled} disabled={disabled || (!item.enabled && (!homeInPool || item.currentGroupId === null)) || !item.homeGroupId} onClick={() => void mutate(item.id, 'policy', { homeGroupId: item.homeGroupId, enabled: !item.enabled })}>{!homeInPool ? '未入池' : item.enabled ? '自动开' : '自动关'}</UiButton>
      </div>
      <div className={styles.opPair}>
        <UiSelect compact ariaLabel={`${item.name} 换到`} value="" placeholder="换到…" disabled={disabled || busy || missing || switchOptions.length === 0}
          options={switchOptions.map((vehicle) => ({ value: String(vehicle.groupId), label: `${vehicle.name}${vehicle.remaining === null ? '' : ` ${vehicle.remaining.toFixed(0)}%`}` }))}
          onChange={(value) => { if (value) void mutate(item.id, 'switch', { targetGroupId: Number(value) }); }} />
        <UiSelect compact ariaLabel={`${item.name} 原车`} value={selectedHome === null ? '' : String(selectedHome)} placeholder="未设原车" disabled={disabled || missing}
          options={vehicles.map((vehicle) => ({ value: String(vehicle.groupId), label: vehicle.name, disabled: vehicle.groupId !== item.homeGroupId && !options.some((option) => option.groupId === vehicle.groupId) }))}
          onChange={(value) => setHome(value)} />
      </div>
      {homeOpen && draft && <div className={styles.homeDraft}>
        <p className={styles.homeHint}>{homeChangeHint({ saved: item.homeSaved, dirty: homeDirty, homeName: draft.name, onHome: draft.groupId === item.currentGroupId, samePool: sameSharePool(draft, current), homeInPool: Boolean(draft.poolId) })}</p>
        <div className={styles.opPair}>
          <UiButton compact variant="outline" disabled={disabled || missing || !selectedHome} onClick={saveHome}>{busy ? '…' : !item.homeSaved && !homeDirty ? '确认原车' : '保存原车'}</UiButton>
          {homeDirty && <UiButton compact variant="ghost" disabled={disabled} onClick={() => setHome('')}>取消</UiButton>}
        </div>
      </div>}
    </div>
    {logOpen && <div className={styles.modal} role="presentation"><button type="button" className={styles.modalBackdrop} aria-label="关闭记录" onClick={() => setLogOpen(false)} /><CutCornerPanel solid className={styles.modalPanel} role="dialog" aria-modal="true" aria-label={`${item.name} 操作记录`}><header><h3>{item.name}</h3><button type="button" onClick={() => setLogOpen(false)}>关闭</button></header>{item.message && <p>{item.message}</p>}{[...item.history].reverse().map((event, index) => <p key={`${event.at}-${index}`}><time>{new Date(event.at).toLocaleString('zh-CN')}</time> {event.kind === 'home' ? '原车 ' : ''}{vehicles.find((vehicle) => vehicle.groupId === event.from)?.name ?? event.from} → {vehicles.find((vehicle) => vehicle.groupId === event.to)?.name ?? event.to}<br />{event.message}</p>)}</CutCornerPanel></div>}
  </article>;
}
