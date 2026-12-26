import { PLUGIN_MANIFEST_BY_FEATURE } from '@/plugins/manifests';
import { extensionKeys } from '@/plugins/installed';
/**
 * 集中式统一模块与插件 Manifest（核心模块与独立插件共用 FeatureKey 语义）。
 *
 * 每个模块具备：
 * - kind：`core`（核心可配置模块）或 `plugin`（src/plugins/<id> 独立插件）。
 * - available：环境变量硬禁用（FEATURE_<KEY>_AVAILABLE=false 时不可用）。
 * - enabled：数据库运行开关（覆盖值 > 环境默认 > 代码默认）。
 * - anonymousRead：仅公开型模块（aiUsage / apiDocs）支持匿名只读。
 * - status：disabled / setup_required / ready / degraded。
 *
 * 禁用模块只停止页面、API、能力与后台任务，不删除数据。
 */

export const FEATURE_KEYS = [
  ...extensionKeys,
  'smartHome',
  'netdash',
  'aiUsage',
  'aiConfig',
  'apiDocs',
  'backup',
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

export type FeatureStatus = 'disabled' | 'setup_required' | 'ready' | 'degraded';

export type FeatureKind = 'core' | 'plugin';

export interface FeatureDefinition {
  key: FeatureKey;
  kind: FeatureKind;
  pluginId: string | null;
  version: string;
  label: string;
  description: string;
  /** 支持匿名只读（仅公开型模块）。 */
  anonymousRead: boolean;
  /** 依赖的其他模块。 */
  dependencies: FeatureKey[];
  /** 管理页面路径（null 表示无独立管理页）。 */
  adminPath: string | null;
  /** 公开页面路径（匿名可访问时）。 */
  publicPath: string | null;
  /** 需要填写配置才能 ready 的配置键（来自 APP_SETTING_DEFINITIONS 或模块配置）。 */
  requiredSettings: string[];
  /** 关联权限 scopes（保留原权限语义）。 */
  scopes: string[];
  /** 关联可调用能力 domain。 */
  capabilityDomains: string[];
  /** 关联后台任务说明。 */
  backgroundTasks: string[];
  /** 关联页面与 API 路由摘要。 */
  routes: string[];
  /** 运维/解耦说明。 */
  notes?: string;
  /** 默认启用（新安装）。 */
  defaultEnabled: boolean;
}

export function fromPlugin(
  key: FeatureKey,
  requiredSettings: string[] = [],
): FeatureDefinition {
  const plugin = PLUGIN_MANIFEST_BY_FEATURE[key];
  if (!plugin) {
    throw new Error(`缺少插件 manifest：${key}`);
  }
  return {
    key,
    kind: 'plugin',
    pluginId: plugin.id,
    version: plugin.version,
    label: plugin.name,
    description: plugin.description,
    anonymousRead: plugin.anonymousRead,
    dependencies: [...plugin.dependencies],
    adminPath: plugin.adminPath,
    publicPath: plugin.publicPath,
    requiredSettings,
    scopes: [...plugin.scopes],
    capabilityDomains: [...plugin.capabilityDomains],
    backgroundTasks: [...plugin.backgroundTasks],
    routes: [...plugin.routes],
    notes: plugin.notes,
    defaultEnabled: plugin.defaultEnabled,
  };
}

/** 新安装安全默认：核心业务模块按需启用；独立插件来自 src/plugins/<id>/manifest.ts。 */
export const FEATURE_DEFINITIONS: Record<FeatureKey, FeatureDefinition> = {
  // 安装器只在独立构建目录生成列举的插件定义。
  smartHome: {
    key: 'smartHome', kind: 'core', pluginId: null, version: '1.0.0',
    label: '智能家居', description: '家庭用电、环境趋势、设备维护与 Home Assistant 实体',
    anonymousRead: false, dependencies: [], adminPath: '/admin/smart-home', publicPath: null,
    requiredSettings: ['smart-home:site:v1'], scopes: ['smartHome:read'],
    capabilityDomains: ['smartHome'], backgroundTasks: ['smart-home-snapshot'],
    routes: ['/admin/smart-home', '/admin/smart-home/floorplan', '/api/smart-home',
      '/api/smart-home/share', '/share/floorplan', '/api/public/floorplan'],
    notes: '使用 smart-home-publish 将 Home Assistant 配置加密导入数据库。所有者可在 3D 户型图中点按开关，拖动调节灯光、温湿度、晾杆与其他已绑定设备。',
    defaultEnabled: false,
  },
  netdash: {
    key: 'netdash',
    kind: 'core',
    pluginId: null,
    version: '2.0.0',
    label: '网络监控与基础设施',
    description: 'OpenWrt 网关、小米 Mesh、Nikki / Clash、AdGuard、ChinaDNS、服务器/Docker/磁盘与测速',
    anonymousRead: false,
    dependencies: [],
    adminPath: '/admin/netdash/v2',
    publicPath: null,
    requiredSettings: [],
    scopes: ['netdash:read', 'netdash:write'],
    capabilityDomains: ['netdash'],
    backgroundTasks: ['netdash-probes', 'netdash-metrics', 'netdash-recovery', 'netdash-speedtest'],
    routes: ['/admin/netdash/v2', '/admin/operations', '/api/netdash/*'],
    notes: '核心告警通知通过系统 Bark 通道直发。',
    defaultEnabled: false,
  },
  aiUsage: {
    key: 'aiUsage',
    kind: 'core',
    pluginId: null,
    version: '1.0.0',
    label: 'AI 用量监控',
    description: 'sub2api 用量、费用与配额窗口监控（公开详情为 sanitized DTO）',
    anonymousRead: true,
    dependencies: [],
    adminPath: null,
    publicPath: null,
    requiredSettings: ['ai-usage-config'],
    scopes: ['aiUsage:read'],
    capabilityDomains: ['aiUsage'],
    backgroundTasks: ['ai-usage-auto-switch', 'ai-usage-daily-snapshot'],
    routes: ['/api/v1/public/ai-usage'],
    notes: '旧 AI 用量独立站点跳转入口已隐藏，仅保留后台任务、API 与 MCP 能力开关。',
    defaultEnabled: false,
  },
  aiConfig: {
    key: 'aiConfig',
    kind: 'core',
    pluginId: null,
    version: '1.0.0',
    label: 'AI 服务配置',
    description: 'OpenAI 兼容服务的 API Key、地址与模型配置',
    anonymousRead: false,
    dependencies: [],
    adminPath: '/admin/ai-config',
    publicPath: null,
    requiredSettings: [],
    scopes: ['aiConfig:read', 'aiConfig:write'],
    capabilityDomains: ['aiConfig'],
    backgroundTasks: [],
    routes: ['/admin/ai-config'],
    defaultEnabled: false,
  },
  apiDocs: {
    key: 'apiDocs',
    kind: 'core',
    pluginId: null,
    version: '1.0.0',
    label: 'API 文档',
    description: 'OpenAPI 规范文档接口开关（无独立页面入口）',
    anonymousRead: true,
    dependencies: [],
    adminPath: null,
    publicPath: null,
    requiredSettings: [],
    scopes: [],
    capabilityDomains: [],
    backgroundTasks: [],
    routes: ['/api/v1/public/openapi.json', '/api/v1/admin/openapi.json'],
    defaultEnabled: true,
  },
  backup: {
    key: 'backup',
    kind: 'core',
    pluginId: null,
    version: '1.0.0',
    label: '备份与恢复',
    description: '加密逻辑归档、SMB/WebDAV 上传与恢复命令生成',
    anonymousRead: false,
    dependencies: [],
    adminPath: '/admin/backups',
    publicPath: null,
    requiredSettings: [],
    scopes: ['backup:read', 'backup:write', 'admin:backups'],
    capabilityDomains: ['backup'],
    backgroundTasks: ['backup-scheduler'],
    routes: ['/admin/backups', '/api/v1/admin/backups/*'],
    defaultEnabled: false,
  },
};

export const CORE_FEATURE_KEYS: readonly FeatureKey[] = FEATURE_KEYS.filter(
  (key) => FEATURE_DEFINITIONS[key].kind === 'core',
);

export const PLUGIN_FEATURE_KEYS: readonly FeatureKey[] = FEATURE_KEYS.filter(
  (key) => FEATURE_DEFINITIONS[key].kind === 'plugin',
);

/** 环境变量硬禁用：FEATURE_<KEY>_AVAILABLE=false。 */
export function isFeatureAvailable(key: FeatureKey): boolean {
  const envKey = `FEATURE_${key.toUpperCase()}_AVAILABLE`;
  const raw = process.env[envKey];
  if (raw === undefined) return true;
  return !['0', 'false', 'no', 'off'].includes(raw.trim().toLowerCase());
}

export function isFeatureKey(value: string): value is FeatureKey {
  return (FEATURE_KEYS as readonly string[]).includes(value);
}
