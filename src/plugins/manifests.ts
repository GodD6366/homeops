
import { installedManifests } from '@/plugins/installed';

import type { FeatureKey } from '@/app/server/features/manifest';
import type { NavigationItemManifest, PluginManifest } from '@/plugins/types';

/**
 * 本地随项目分发的全部内置插件 Manifest 清单（纯元数据，客户端与服务端双端安全导入）。
 */
export const BUILTIN_PLUGIN_MANIFESTS: readonly PluginManifest[] = installedManifests;

export const PLUGIN_MANIFEST_BY_ID: Readonly<Record<string, PluginManifest>> = Object.fromEntries(
  BUILTIN_PLUGIN_MANIFESTS.map((manifest) => [manifest.id, manifest]),
);

export const PLUGIN_MANIFEST_BY_FEATURE: Readonly<Partial<Record<FeatureKey, PluginManifest>>> = Object.fromEntries(
  BUILTIN_PLUGIN_MANIFESTS.map((manifest) => [manifest.featureKey, manifest]),
);

export const PLUGIN_NAVIGATION_ITEMS: readonly NavigationItemManifest[] = BUILTIN_PLUGIN_MANIFESTS.flatMap(
  (manifest) => manifest.navigation,
);
