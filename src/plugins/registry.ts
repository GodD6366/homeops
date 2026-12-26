import type { CapabilityDefinition } from '@/app/server/capabilities/types';
import type { FeatureKey } from '@/app/server/features/manifest';
import type { HomeOpsPlugin, NavigationItemManifest, PluginManifest } from '@/plugins/types';

/**
 * 进程内插件注册表（随项目启动注册，负责插件元数据、能力汇总、就绪检测与后台任务启停）。
 */
export class PluginRegistry {
  private readonly pluginsById = new Map<string, HomeOpsPlugin>();
  private readonly pluginsByFeature = new Map<FeatureKey, HomeOpsPlugin>();

  register(...plugins: HomeOpsPlugin[]): this {
    for (const plugin of plugins) {
      const { id, featureKey } = plugin.manifest;
      if (this.pluginsById.has(id)) {
        // 幂等注册：同一插件重复注册直接跳过，避免热重载或多次初始化抛错
        continue;
      }
      if (this.pluginsByFeature.has(featureKey)) {
        throw new Error(`插件 FeatureKey 冲突：${featureKey} 已被其他插件占用`);
      }
      this.pluginsById.set(id, plugin);
      this.pluginsByFeature.set(featureKey, plugin);
    }
    return this;
  }

  getById(id: string): HomeOpsPlugin | undefined {
    return this.pluginsById.get(id);
  }

  getByFeature(key: FeatureKey): HomeOpsPlugin | undefined {
    return this.pluginsByFeature.get(key);
  }

  list(): HomeOpsPlugin[] {
    return [...this.pluginsById.values()];
  }

  listManifests(): PluginManifest[] {
    return this.list().map((plugin) => plugin.manifest);
  }

  listNavigationItems(): NavigationItemManifest[] {
    return this.list().flatMap((plugin) => plugin.manifest.navigation);
  }

  collectCapabilities(): CapabilityDefinition[] {
    const all: CapabilityDefinition[] = [];
    for (const plugin of this.list()) {
      if (!plugin.getCapabilities) continue;
      const defs = plugin.getCapabilities();
      all.push(...defs);
    }
    return all;
  }
}

const globalForPlugins = globalThis as typeof globalThis & {
  __homeopsPluginRegistry?: PluginRegistry;
  __homeopsBuiltinPluginsRegistered?: boolean;
};

export function getPluginRegistry(): PluginRegistry {
  globalForPlugins.__homeopsPluginRegistry ??= new PluginRegistry();
  return globalForPlugins.__homeopsPluginRegistry;
}

export function isBuiltinPluginsRegistered(): boolean {
  return globalForPlugins.__homeopsBuiltinPluginsRegistered === true;
}

export function markBuiltinPluginsRegistered(): void {
  globalForPlugins.__homeopsBuiltinPluginsRegistered = true;
}
