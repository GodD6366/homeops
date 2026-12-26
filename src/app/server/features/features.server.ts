import { getRepositories } from '@/app/server/repositories';
import { hasHomeSettings } from '@/app/server/smart-home/private-site';
import type { JsonValue } from '@/app/server/repositories/types';
import {
  FEATURE_DEFINITIONS,
  FEATURE_KEYS,
  isFeatureAvailable,
  isFeatureKey,
} from '@/app/server/features/manifest';
import type { FeatureKind, FeatureKey, FeatureStatus } from '@/app/server/features/manifest';
import { getAppSettingsForDisplay } from '@/app/server/app-config.server';
import { getAiUsageConfig } from '@/app/server/ai-usage-config.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { registerBuiltinPlugins, syncPluginBackgroundTasks } from '@/plugins/bootstrap';
import { getPluginRegistry } from '@/plugins/registry';

/**
 * Feature 开关存储（AppConfig `feature-flags`）与统一模块/插件状态计算。
 * 配置优先级固定：环境变量硬禁用 > 数据库覆盖值 > 代码默认值；禁止运行时修改 process.env。
 */

const FEATURE_FLAGS_KEY = 'feature-flags';
const FEATURE_ANON_KEY = 'feature-anonymous';

const globalState = globalThis as typeof globalThis & {
  __featureFlagsCache?: { flags: Record<string, boolean>; initialized: boolean; loading: Promise<Record<string, boolean>> | null };
  __featureAnonCache?: { flags: Record<string, boolean>; initialized: boolean; loading: Promise<Record<string, boolean>> | null };
};

function getCache() {
  globalState.__featureFlagsCache ??= { flags: {}, initialized: false, loading: null };
  return globalState.__featureFlagsCache;
}

function normalizeFlags(value: unknown): Record<string, boolean> {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  return Object.fromEntries(
    FEATURE_KEYS
      .filter((key) => typeof raw[key] === 'boolean')
      .map((key) => [key, raw[key] as boolean]),
  );
}

async function loadFlags(): Promise<Record<string, boolean>> {
  const cache = getCache();
  if (cache.initialized) return cache.flags;
  if (cache.loading) return cache.loading;
  cache.loading = (async () => {
    try {
      const value = await getRepositories().appConfig.getJson(FEATURE_FLAGS_KEY);
      cache.flags = normalizeFlags(value);
    } catch (error) {
      console.error('读取功能开关失败:', error);
      cache.flags = {};
    } finally {
      cache.initialized = true;
    }
    return cache.flags;
  })().finally(() => {
    cache.loading = null;
  });
  return cache.loading;
}

/**
 * 进程启动初始化：注册内置独立插件 + 首次初始化智能启用（已有覆盖时不干预）。
 */
export async function ensureFeatureFlags(): Promise<void> {
  registerBuiltinPlugins();
  const cache = getCache();
  if (cache.initialized) return;
  await loadFlags();
  if (Object.keys(cache.flags).length > 0) return;

  const current = await getAppSettingsForDisplay();
  const settingsEnv = Object.fromEntries(current.settings.map((item) => [item.key, item.value]));
  const hasSetting = (key: string) => Boolean((settingsEnv as Record<string, unknown>)[key]);

  const netdashConfig = await getNetDashConfig();
  const aiUsage = await getAiUsageConfig();

  const next: Record<string, boolean> = {
    netdash: netdashConfig.showAnomalyCenter
      || hasSetting('OPENWRT_ROUTER_URL')
      || hasSetting('OPENWRT_ROUTER_PASSWORD')
      || hasSetting('IKUAI_URL')
      || hasSetting('ADGUARD_URL')
      || hasSetting('SURGE_URL'),
    aiUsage: Boolean(aiUsage.apiKey) && aiUsage.accounts.length > 0,
    aiConfig: Boolean((await getRepositories().aiConfig.findFirst())?.apiKey),
    apiDocs: true,
    backup: Boolean(process.env.BACKUP_ENCRYPTION_KEY),
  };

  for (const key of FEATURE_KEYS) {
    if (next[key]) cache.flags[key] = true;
  }
  await saveFlags(cache.flags);
}

async function saveFlags(flags: Record<string, boolean>): Promise<void> {
  await getRepositories().appConfig.upsertJson(FEATURE_FLAGS_KEY, flags as unknown as JsonValue);
  const cache = getCache();
  cache.flags = flags;
  cache.initialized = true;
}

/** 模块或插件是否启用（环境变量硬禁用优先拦截，其次数据库覆盖 > 代码默认）。 */
export async function isFeatureEnabled(key: FeatureKey): Promise<boolean> {
  if (!isFeatureAvailable(key)) return false;
  const flags = await loadFlags();
  const overridden = flags[key];
  if (typeof overridden === 'boolean') return overridden;
  if (key === 'smartHome') return hasHomeSettings();
  return FEATURE_DEFINITIONS[key].defaultEnabled;
}

export async function setFeatureEnabled(key: FeatureKey, enabled: boolean): Promise<'started' | 'stopped' | 'noop'> {
  if (!isFeatureKey(key)) throw new Error('不支持的功能开关');
  if (enabled && !isFeatureAvailable(key)) {
    throw new Error(`模块「${FEATURE_DEFINITIONS[key].label}」已被环境变量禁用（FEATURE_${key.toUpperCase()}_AVAILABLE=false）`);
  }
  const flags = await loadFlags();
  flags[key] = enabled;
  await saveFlags(flags);
  return syncPluginBackgroundTasks(key, enabled);
}

export async function resetFeatureFlag(key: FeatureKey): Promise<'started' | 'stopped' | 'noop'> {
  if (!isFeatureKey(key)) throw new Error('不支持的功能开关');
  const flags = await loadFlags();
  delete flags[key];
  await saveFlags(flags);
  const effectiveEnabled = await isFeatureEnabled(key);
  return syncPluginBackgroundTasks(key, effectiveEnabled);
}

/** 匿名只读开关（仅公开型模块）：安全默认关闭；数据库覆盖 > 代码默认(false)。 */
export async function isFeatureAnonymousRead(key: FeatureKey): Promise<boolean> {
  const definition = FEATURE_DEFINITIONS[key];
  if (!definition.anonymousRead) return false;
  const cache = globalState.__featureAnonCache ??= { flags: {}, initialized: false, loading: null };
  if (!cache.initialized) {
    try {
      const value = await getRepositories().appConfig.getJson(FEATURE_ANON_KEY);
      cache.flags = normalizeFlags(value);
    } catch {
      cache.flags = {};
    } finally {
      cache.initialized = true;
    }
  }
  return cache.flags[key] ?? false;
}

export async function setFeatureAnonymousRead(key: FeatureKey, value: boolean): Promise<void> {
  if (!FEATURE_DEFINITIONS[key]?.anonymousRead) throw new Error('该模块不支持匿名只读');
  const cache = globalState.__featureAnonCache ??= { flags: {}, initialized: false, loading: null };
  if (!cache.initialized) await isFeatureAnonymousRead(key);
  cache.flags[key] = value;
  await getRepositories().appConfig.upsertJson(FEATURE_ANON_KEY, cache.flags as unknown as JsonValue);
}

export interface FeatureState {
  key: FeatureKey;
  kind: FeatureKind;
  pluginId: string | null;
  version: string;
  label: string;
  description: string;
  available: boolean;
  enabled: boolean;
  /** 当前匿名只读是否开启。 */
  anonymousRead: boolean;
  /** 该模块是否支持配置匿名只读。 */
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

/** 计算全部核心模块与独立插件状态（用于 /admin/features、可见性 API 与页面/API/任务开关）。 */
export async function getFeatureStates(): Promise<FeatureState[]> {
  registerBuiltinPlugins();
  const states: FeatureState[] = [];
  for (const key of FEATURE_KEYS) {
    const definition = FEATURE_DEFINITIONS[key];
    const available = isFeatureAvailable(key);
    const enabled = available && (await isFeatureEnabled(key));
    states.push({
      key,
      kind: definition.kind,
      pluginId: definition.pluginId,
      version: definition.version,
      label: definition.label,
      description: definition.description,
      available,
      enabled,
      anonymousRead: await isFeatureAnonymousRead(key),
      anonymousReadSupported: definition.anonymousRead,
      dependencies: definition.dependencies,
      status: enabled ? await computeStatus(key) : 'disabled',
      adminPath: definition.adminPath,
      publicPath: definition.publicPath,
      scopes: definition.scopes,
      capabilityDomains: definition.capabilityDomains,
      backgroundTasks: definition.backgroundTasks,
      routes: definition.routes,
      notes: definition.notes ?? null,
    });
  }
  return states;
}

async function computeStatus(key: FeatureKey): Promise<FeatureStatus> {
  try {
    const ready = await isFeatureReady(key);
    return ready ? 'ready' : 'setup_required';
  } catch {
    return 'degraded';
  }
}

/** 模块或插件是否配置完整（ready）。优先执行已注册插件自带的 checkReady。 */
export async function isFeatureReady(key: FeatureKey): Promise<boolean> {
  registerBuiltinPlugins();
  const plugin = getPluginRegistry().getByFeature(key);
  if (plugin?.checkReady) {
    return plugin.checkReady();
  }
  switch (key) {
    case 'smartHome':
      return hasHomeSettings();
    case 'aiUsage': {
      const config = await getAiUsageConfig();
      return Boolean(config.apiKey) && config.accounts.length > 0;
    }
    case 'netdash': {
      const config = await getNetDashConfig();
      return config.enabledRules['source-health'] !== undefined;
    }
    case 'aiConfig': {
      try {
        const { getAIConfig } = await import('@/app/server/ai-config.server');
        await getAIConfig();
        return true;
      } catch {
        return false;
      }
    }
    case 'backup':
      return Boolean(process.env.BACKUP_ENCRYPTION_KEY?.trim());
    default:
      return true;
  }
}

/** 刷新缓存（管理页面修改后调用）。 */
export function invalidateFeatureCache(): void {
  const cache = getCache();
  cache.initialized = false;
  cache.loading = null;
}
