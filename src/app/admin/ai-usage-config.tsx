'use client';

import { useCallback, useEffect, useState } from 'react';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import {
  DEFAULT_AI_USAGE_PALETTE_ID,
  DEFAULT_VEHICLE_ENERGY_TYPE,
  VEHICLE_ENERGY_TYPES,
} from '@/app/types/ai-usage.type';
import { CYBER_PALETTES, resolvePaletteForTheme } from '@/app/ai-usage/palettes';
import { useTheme } from '@/app/components/ThemeProvider';
import type { AiUsagePaletteId, VehicleEnergyType } from '@/app/types/ai-usage.type';

interface AiUsageSharePool {
  id: string;
  name: string;
}

interface AiUsageAccountConfig {
  id: number;
  groupName: string;
  energyType: VehicleEnergyType;
  poolId?: string | null;
}

interface AiUsageConfig {
  autoSwitchThresholdPercent?: number;
  baseUrl: string;
  apiKey: string;
  paletteId?: AiUsagePaletteId;
  ignoredIps?: string[];
  sharePools?: AiUsageSharePool[];
  accounts: AiUsageAccountConfig[];
}

interface EditableAccount {
  rowKey: string;
  id: string;
  groupName: string;
  energyType: VehicleEnergyType;
  poolId: string;
}

const ENERGY_TYPE_LABELS: Record<VehicleEnergyType, string> = {
  generic: '通用',
  fuel: '燃油',
  electric: '纯电',
  hybrid: '混动',
};

export default function AiUsageConfigPage({ embedded = false, onAuthExpired, onSaved }: {
  embedded?: boolean;
  onAuthExpired?: () => void;
  onSaved?: () => void;
}) {
  const { resolved } = useTheme();
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [paletteId, setPaletteId] = useState<AiUsagePaletteId>(DEFAULT_AI_USAGE_PALETTE_ID);
  const [accounts, setAccounts] = useState<EditableAccount[]>([]);
  const [pools, setPools] = useState<AiUsageSharePool[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/v1/admin/ai-usage/settings', { cache: 'no-store' });
      if (response.status === 401 || response.status === 403) { onAuthExpired?.(); throw new Error('登录已失效或没有管理权限'); }
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '读取失败');
      const data = json.data.config as AiUsageConfig;
      setReady(true);
      setBaseUrl(data.baseUrl);
      setApiKey(data.apiKey);
      setPaletteId(data.paletteId ?? DEFAULT_AI_USAGE_PALETTE_ID);
      setPools(data.sharePools ?? []);
      setAccounts(data.accounts.map((account, index) => ({
        rowKey: `${account.id}-${index}`,
        id: String(account.id),
        groupName: account.groupName,
        energyType: account.energyType ?? DEFAULT_VEHICLE_ENERGY_TYPE,
        poolId: account.poolId ?? '',
      })));
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取配置失败');
    }
  }, [onAuthExpired]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 数据加载（异步 setState）
    void load();
  }, [load]);

  function updateAccount(rowKey: string, patch: Partial<Omit<EditableAccount, 'rowKey'>>) {
    setAccounts((current) => current.map((account) => (
      account.rowKey === rowKey ? { ...account, ...patch } : account
    )));
  }

  function addAccount() {
    setAccounts((current) => [
      ...current,
      {
        rowKey: `new-${crypto.randomUUID()}`,
        id: '',
        groupName: '',
        energyType: DEFAULT_VEHICLE_ENERGY_TYPE,
        poolId: '',
      },
    ]);
  }

  function removeAccount(rowKey: string) {
    setAccounts((current) => current.filter((account) => account.rowKey !== rowKey));
  }

  function validateAccounts(): AiUsageAccountConfig[] {
    if (accounts.length === 0) throw new Error('至少需要配置一辆车');
    const seenIds = new Set<number>();
    return accounts.map((account, index) => {
      const id = Number(account.id);
      const groupName = account.groupName.trim();
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`第 ${index + 1} 辆车的账号 ID 必须是正整数`);
      if (!groupName) throw new Error(`第 ${index + 1} 辆车缺少 Key 分组名`);
      if (seenIds.has(id)) throw new Error(`账号 ID #${id} 重复`);
      seenIds.add(id);
      if (account.poolId && !pools.some((pool) => pool.id === account.poolId)) throw new Error(`「${groupName}」加入了不存在的共享池`);
      return { id, groupName, energyType: account.energyType, poolId: account.poolId || null };
    });
  }

  async function save() {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      // 共享池、阈值和 IP 过滤由各自页面保存；这里不提交，避免覆盖。
      const body: Record<string, unknown> = {
        baseUrl,
        paletteId,
        accounts: validateAccounts(),
      };
      if (apiKey && !apiKey.includes('*')) body.apiKey = apiKey;
      const response = await fetch('/api/v1/admin/ai-usage/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.status === 401 || response.status === 403) { onAuthExpired?.(); throw new Error('登录已失效或没有管理权限'); }
      const json = await response.json();
      if (!response.ok) throw new Error(json?.error?.message ?? '保存失败');
      setNotice(json.data.message ?? '配置已保存');
      await load();
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    } finally { setBusy(false); }
  }

  async function testConnection() {
    if (busy || !ready) return;
    setBusy(true);
    setTestResult('测试中…');
    try {
      const response = await fetch('/api/v1/admin/ai-usage/actions/test', { method: 'POST' });
      if (response.status === 401 || response.status === 403) { onAuthExpired?.(); return; }
      const json = await response.json().catch(() => ({}));
      setTestResult(response.ok ? `✓ ${json.data?.message ?? '连接成功'}` : `✗ ${json.error?.message ?? '连接失败'}`);
    } catch { setTestResult('连接测试失败，请检查网络'); }
    finally { setBusy(false); }
  }

  const content = (
      <div className="homeopsTheme max-w-3xl mx-auto space-y-4">
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        {notice && <p className="text-sm text-emerald-600 dark:text-emerald-400">{notice}</p>}
        <div>
          <label className="block text-sm text-gray-600 mb-1">管理 API 地址（包含 /api/v1）</label>
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className="w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2" />
        </div>
        <div>
          <label className="block text-sm text-gray-600 mb-1">管理 API Key（留空或含 * 时不覆盖）</label>
          <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} type="password" className="w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2" />
        </div>
        <div>
          <h2 className="text-sm font-medium text-gray-800 dark:text-gray-200">3D 用量图配色</h2>
          <p className="mt-1 text-xs text-gray-500">全局生效，所有车辆共用一套配色；默认电子绿。修改后用量页会在下次刷新数据时同步。</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-3">
            {CYBER_PALETTES.map((basePalette) => {
              const palette = resolvePaletteForTheme(basePalette, resolved);
              const active = paletteId === palette.id;
              return (
                <button
                  key={palette.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPaletteId(palette.id)}
                  className={`flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-left ${active ? 'text-gray-900 dark:text-white' : 'text-gray-500'}`}
                  style={{
                    borderColor: active ? palette.accent : undefined,
                    background: active ? `${palette.accent}14` : undefined,
                    boxShadow: active && resolved === 'dark' ? `0 0 12px ${palette.accent}33` : undefined,
                  }}
                >
                  <span className="text-sm font-medium">{palette.label}</span>
                  <span className="flex h-6 items-end gap-0.5" aria-hidden="true">
                    {palette.levels.slice(1).map((color, index) => (
                      <i
                        key={color}
                        className="block w-1.5 rounded-[1px]"
                        style={{
                          height: `${6 + index * 5}px`,
                          background: color,
                          boxShadow: resolved === 'dark' ? `0 0 5px ${color}` : undefined,
                        }}
                      />
                    ))}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium text-gray-800 dark:text-gray-200">监控车辆</h2>
              <p className="mt-1 text-xs text-gray-500">Key 分组名需要精确匹配；能源类型只影响车辆卡片的仪表和背景。共享池在 Key 管理里改，IP 过滤在 IP 分组里改。</p>
            </div>
            <button type="button" onClick={addAccount} className="shrink-0 rounded-md border border-sky-600 px-3 py-1.5 text-sm text-sky-600 hover:bg-sky-600 hover:text-white dark:text-sky-400">
              添加车辆
            </button>
          </div>
          <div className="overflow-hidden rounded-lg border border-gray-300 dark:border-gray-700">
            <div className="hidden grid-cols-[5rem_minmax(0,1fr)_6rem_3rem] gap-3 border-b border-gray-300 bg-gray-50 px-3 py-2 text-xs text-gray-500 dark:border-gray-700 dark:bg-gray-900 sm:grid">
              <span>账号 ID</span>
              <span>Key 分组名</span>
              <span>能源类型</span>
              <span className="text-right">操作</span>
            </div>
            {accounts.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-gray-500">暂无车辆，点击“添加车辆”开始配置。</p>
            ) : (
              <div className="divide-y divide-gray-200 dark:divide-gray-700">
                {accounts.map((account, index) => (
                  <div key={account.rowKey} className="grid gap-2 bg-white p-3 dark:bg-gray-800 sm:grid-cols-[5rem_minmax(0,1fr)_6rem_3rem] sm:items-center sm:gap-3">
                    <label className="grid gap-1 text-xs text-gray-500 sm:block">
                      <span className="sm:sr-only">第 {index + 1} 辆车账号 ID</span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        inputMode="numeric"
                        value={account.id}
                        onChange={(event) => updateAccount(account.rowKey, { id: event.target.value })}
                        aria-label={`第 ${index + 1} 辆车账号 ID`}
                        className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-2 font-mono text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
                      />
                    </label>
                    <label className="grid gap-1 text-xs text-gray-500 sm:block">
                      <span className="sm:sr-only">第 {index + 1} 辆车 Key 分组名</span>
                      <input
                        value={account.groupName}
                        onChange={(event) => updateAccount(account.rowKey, { groupName: event.target.value })}
                        aria-label={`第 ${index + 1} 辆车 Key 分组名`}
                        className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
                      />
                    </label>
                    <label className="grid gap-1 text-xs text-gray-500 sm:block">
                      <span className="sm:sr-only">第 {index + 1} 辆车能源类型</span>
                      <select
                        value={account.energyType}
                        onChange={(event) => updateAccount(account.rowKey, { energyType: event.target.value as VehicleEnergyType })}
                        aria-label={`第 ${index + 1} 辆车能源类型`}
                        className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
                      >
                        {VEHICLE_ENERGY_TYPES.map((energyType) => (
                          <option key={energyType} value={energyType}>{ENERGY_TYPE_LABELS[energyType]}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => removeAccount(account.rowKey)}
                      aria-label={`删除第 ${index + 1} 辆车`}
                      className="justify-self-start rounded-md px-2.5 py-2 text-sm text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 sm:justify-self-end"
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <p className="text-xs text-gray-500">这里只改数据源、配色和监控车辆。借车范围在 Key 管理的共享池里调整。</p>
        <div className="flex flex-wrap items-center gap-3">
          <button disabled={busy || !ready} onClick={() => void save()} className="bg-sky-600 hover:bg-sky-700 text-white rounded-md px-4 py-2">保存</button>
          <button disabled={busy || !ready} onClick={() => void testConnection()} className="bg-gray-700 hover:bg-gray-800 text-white rounded-md px-4 py-2">测试连接</button>
          {testResult && <span className="text-sm text-gray-600">{testResult}</span>}
        </div>
      </div>
  );
  return embedded ? content : <AdminConsoleShell eyebrow="ADMIN / AI USAGE" title="AI 用量监控配置" description="配置 sub2api 管理连接，并为每辆车指定唯一的 Key 归集分组。">{content}</AdminConsoleShell>;
}
