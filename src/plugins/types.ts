import type { CapabilityDefinition } from '@/app/server/capabilities/types';
import type { FeatureKey } from '@/app/server/features/manifest';

export type NavigationGroupId = 'infra' | 'network' | 'plugins' | 'system';

export type NavigationIconKey =
  | 'layout-dashboard'
  | 'network'
  | 'laptop'
  | 'cpu'
  | 'server'
  | 'boxes'
  | 'hard-drive'
  | 'gauge'
  | 'tv'
  | 'router'
  | 'chart'
  | 'globe'
  | 'shield-check'
  | 'split'
  | 'cable'
  | 'monitor-smartphone'
  | 'route'
  | 'history'
  | 'keyboard'
  | 'lightbulb'
  | 'activity'
  | 'webhook'
  | 'panels-top-left'
  | 'settings'
  | 'puzzle'
  | 'bot'
  | 'key-round'
  | 'archive-restore'
  | 'clipboard-list'
  | 'bar-chart'
  | 'sparkles'
  | 'book-open';

export interface NavigationItemManifest {
  id: string;
  label: string;
  href: string;
  icon: NavigationIconKey;
  group: NavigationGroupId;
  /** 绑定的统一 FeatureKey；省略表示系统常驻入口。 */
  feature?: FeatureKey;
  kind: 'core' | 'plugin' | 'system';
  pluginId?: string;
  /** 是否仅管理员可见（默认 true）。 */
  ownerOnly?: boolean;
  /** 开启 anonymousRead 后匿名访客是否可见。 */
  anonymousAccessible?: boolean;
  description?: string;
}

export interface NavigationGroupManifest {
  id: NavigationGroupId;
  label: string;
  meta: string;
  items: NavigationItemManifest[];
}

export interface PluginManifest {
  /** 插件唯一 ID（对应 src/plugins/<id> 目录名）。 */
  id: string;
  /** 复用的统一 FeatureKey，与 /admin/features 开关一致。 */
  featureKey: FeatureKey;
  name: string;
  version: string;
  description: string;
  /** 随项目本地分发的目录路径（相对于仓库根）。 */
  directory: string;
  category: 'plugin';
  defaultEnabled: boolean;
  anonymousRead: boolean;
  dependencies: FeatureKey[];
  adminPath: string | null;
  publicPath: string | null;
  /** 页面与 API 路由清单（供管理台审计与文档展示）。 */
  routes: string[];
  /** 关联权限 scopes（保留原权限语义）。 */
  scopes: string[];
  /** 关联可调用能力 domain。 */
  capabilityDomains: string[];
  /** 关联后台任务标识。 */
  backgroundTasks: string[];
  /** 解耦或运维说明。 */
  notes?: string;
  /** 导航入口清单。 */
  navigation: NavigationItemManifest[];
}

export interface HomeOpsPlugin {
  manifest: PluginManifest;
  /** 暴露插件自带的可调用能力定义。 */
  getCapabilities?: () => CapabilityDefinition[];
  /** 检查插件配置是否就绪。 */
  checkReady?: () => Promise<boolean>;
  /** 启动插件后台任务（需幂等且尊重 APP_BACKGROUND_JOBS_ENABLED）。 */
  startTasks?: () => Promise<void> | void;
  /** 停止插件后台任务并释放设备/定时器资源（需幂等）。 */
  stopTasks?: () => Promise<void> | void;
}
