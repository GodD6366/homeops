import { installedPlugins } from '@/plugins/installed.server';
import {
  getPluginRegistry,
  isBuiltinPluginsRegistered,
  markBuiltinPluginsRegistered,
} from '@/plugins/registry';

import type { CapabilityDefinition } from '@/app/server/capabilities/types';
import type { FeatureKey } from '@/app/server/features/manifest';
import type { HomeOpsPlugin } from '@/plugins/types';

export const BUILTIN_PLUGINS: readonly HomeOpsPlugin[] = installedPlugins;

/** 启动阶段幂等注册全部随项目本地分发的独立插件。 */
export function registerBuiltinPlugins(): readonly HomeOpsPlugin[] {
  const registry = getPluginRegistry();
  if (!isBuiltinPluginsRegistered()) {
    registry.register(...BUILTIN_PLUGINS);
    markBuiltinPluginsRegistered();
  }
  return registry.list();
}

/** 根据当前启停状态同步单个插件的后台任务（启则拉起，停则停止并释放资源）。 */
export async function syncPluginBackgroundTasks(
  featureKey: FeatureKey,
  enabled: boolean,
): Promise<'started' | 'stopped' | 'noop'> {
  registerBuiltinPlugins();
  const plugin = getPluginRegistry().getByFeature(featureKey);
  if (!plugin) return 'noop';
  if (enabled) {
    const raw = process.env.APP_BACKGROUND_JOBS_ENABLED;
    const jobsEnabled = raw === undefined ? process.env.NODE_ENV === 'production'
      : !['0', 'false', 'no', 'off'].includes(raw.trim().toLowerCase());
    if (!jobsEnabled || !plugin.startTasks) return 'noop';
    await plugin.startTasks();
    return 'started';
  }
  if (!plugin.stopTasks) return 'noop';
  await plugin.stopTasks();
  return 'stopped';
}

/**
 * 在 instrumentation 启动阶段按 feature 开关启动单个或全部已注册插件的后台任务。
 * 若插件已停用，则不启动任务（若存在残留任务会确保停止）。
 */
export async function ensurePluginBackgroundTasks(featureKey?: FeatureKey): Promise<void> {
  registerBuiltinPlugins();
  const { isFeatureEnabled } = await import('@/app/server/features/features.server');
  const registry = getPluginRegistry();
  const targets = featureKey
    ? [registry.getByFeature(featureKey)].filter((item): item is HomeOpsPlugin => Boolean(item))
    : registry.list();

  for (const plugin of targets) {
    const enabled = await isFeatureEnabled(plugin.manifest.featureKey);
    await syncPluginBackgroundTasks(plugin.manifest.featureKey, enabled);
  }
}

/** 收集所有已注册插件暴露的可调用能力。 */
export function getRegisteredPluginCapabilities(): CapabilityDefinition[] {
  registerBuiltinPlugins();
  return getPluginRegistry().collectCapabilities();
}
