import { extensionSettings, extensionDefaults, extensionFeatures } from '@/plugins/settings.server';
import { getRepositories } from '@/app/server/repositories';
import { invalidateNetDashCache, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import type { JsonValue } from '@/app/server/repositories/types';
import { decryptSecret, encryptSecret, isEncryptedSecret, warnPlaintextSecrets } from '@/app/server/security/config-encryption.server';

export type AppSettingType = 'text' | 'password' | 'boolean' | 'number';
export type AppSettingGroup = '网络监控' | '首页服务' | '通知' | '显示屏';

export interface AppSettingDefinition {
  key: string;
  label: string;
  group: AppSettingGroup;
  type: AppSettingType;
  description: string;
  sensitive?: boolean;
  min?: number;
  max?: number;
}

export interface AppFeatureDefinition {
  key: string;
  label: string;
  description: string;
  defaultValue: boolean;
}

type StoredSettings = {
  env: Record<string, string | number | boolean>;
  features: Record<string, boolean>;
};

const CONFIG_KEY = 'runtime-settings';

export const APP_SETTING_DEFINITIONS: AppSettingDefinition[] = [
  ...extensionSettings,
  { key: 'NETDASH_MESH_URL', label: 'Mesh控制器地址', group: '网络监控', type: 'text', description: '小米Mesh管理端的局域网地址' },
  { key: 'NETDASH_MESH_PASSWORD', label: 'Mesh独立密码', group: '网络监控', type: 'password', sensitive: true, description: '仅读取设备明细' },
  { key: 'NETDASH_MESH_USE_XIAOMI_PASSWORD', label: '复用小米密码', group: '网络监控', type: 'boolean', description: '仅在控制器使用相同密码时开启' },
  { key: 'OPENCLAW_HOOK_URL', label: 'OpenClaw网关', group: '首页服务', type: 'text', description: '使用同源健康检查' },
  { key: 'POCKET_ID_ISSUER', label: 'PocketID发行方', group: '首页服务', type: 'text', description: 'HTTPS根地址' },
  { key: 'POCKET_ID_CLIENT_ID', label: 'PocketID客户端', group: '首页服务', type: 'text', description: '客户端标识' },
  { key: 'POCKET_ID_SUB', label: 'PocketID用户标识', group: '首页服务', type: 'password', sensitive: true, description: '限定允许登录的subject' },
  { key: 'POCKET_ID_USERNAME', label: 'PocketID管理员', group: '首页服务', type: 'text', description: '绑定现有管理员用户名' },
  { key: 'OPENWRT_ROUTER_URL', label: 'OpenWrt 地址', group: '网络监控', type: 'text', description: 'ubus 根地址，例如 http://192.0.2.1；用于监控、设备状态与 Nikki 接管控制' },
  { key: 'OPENWRT_ROUTER_USERNAME', label: 'OpenWrt 用户名', group: '网络监控', type: 'text', description: '通常为 root；留空按 root 处理' },
  { key: 'OPENWRT_ROUTER_PASSWORD', label: 'OpenWrt 管理密码', group: '网络监控', type: 'password', sensitive: true, description: 'LuCI 登录密码，用于 ubus 会话与 Nikki 控制；保存后不会回传明文' },
  { key: 'XIAOMI_ROUTER_URL', label: '小米路由器地址', group: '网络监控', type: 'text', description: '原厂管理后台根地址，例如 http://192.0.2.1；用于只读监控与连接测试' },
  { key: 'XIAOMI_ROUTER_PASSWORD', label: '小米路由器管理密码', group: '网络监控', type: 'password', sensitive: true, description: '本地后台管理密码，非小米账号或宽带密码；保存后不会回传明文' },
  { key: 'ADGUARD_URL', label: 'AdGuard Home 地址', group: '网络监控', type: 'text', description: 'AdGuard Home API 地址' },
  { key: 'ADGUARD_USERNAME', label: 'AdGuard 用户名', group: '网络监控', type: 'text', description: 'AdGuard Home 登录用户名' },
  { key: 'ADGUARD_PASSWORD', label: 'AdGuard 密码', group: '网络监控', type: 'password', sensitive: true, description: 'AdGuard Home 登录密码' },
  { key: 'ADGUARD_DOMAIN_FILTER', label: 'AdGuard 域名过滤', group: '网络监控', type: 'text', description: '逗号分隔的隐藏域名规则' },
  { key: 'UPTIMEROBOT_API_KEY', label: 'UptimeRobot API Key', group: '网络监控', type: 'password', sensitive: true, description: '只读拉取监控状态；失败时自动降级到公开状态页' },
  { key: 'UPTIMEROBOT_STATUS_PAGE_URL', label: 'UptimeRobot 状态页', group: '网络监控', type: 'text', description: '公开状态页地址，作为无需密钥的只读降级数据源' },
  { key: 'NETDASH_RECOVERY_ENABLED', label: '启用网络自愈', group: '网络监控', type: 'boolean', description: '启动后台故障判断；关闭时不会轮询 UptimeRobot 或执行动作' },
  { key: 'NETDASH_RECOVERY_DRY_RUN', label: '自愈观察模式', group: '网络监控', type: 'boolean', description: '开启时只记录和通知，不自动执行路由器重拨或重启' },
  { key: 'NETDASH_RECOVERY_MONITOR_IDS', label: '参与判断的 Monitor ID', group: '网络监控', type: 'text', description: '逗号分隔；留空表示状态页内全部监控项' },
  { key: 'NETDASH_RECOVERY_LOCAL_HEALTH_URLS', label: '内网健康检查地址', group: '网络监控', type: 'text', description: '逗号分隔；用于区分公网入口故障与内网服务故障' },
  { key: 'NETDASH_RECOVERY_PUBLIC_HOSTS', label: '公网域名核验', group: '网络监控', type: 'text', description: '逗号分隔；用于核验公网域名 DNS 解析是否可用' },
  { key: 'NETDASH_RECOVERY_MIN_DOWN_MONITORS', label: '最少同时故障监控数', group: '网络监控', type: 'number', min: 2, max: 20, description: '少于该数量只通知，不执行路由器动作' },
  { key: 'NETDASH_RECOVERY_CONFIRMATIONS', label: '连续确认次数', group: '网络监控', type: 'number', min: 2, max: 10, description: '连续多轮证据一致后才进入修复流程' },
  { key: 'NETDASH_RECOVERY_REBOOT_START_HOUR', label: '允许重启开始小时', group: '网络监控', type: 'number', min: 0, max: 23, description: 'Asia/Shanghai 小时，开始时间包含在窗口内' },
  { key: 'NETDASH_RECOVERY_REBOOT_END_HOUR', label: '允许重启结束小时', group: '网络监控', type: 'number', min: 1, max: 24, description: 'Asia/Shanghai 小时，结束时间不包含在窗口内' },
  { key: 'NETDASH_RECOVERY_REBOOT_COOLDOWN_MINUTES', label: '重启冷却分钟数', group: '网络监控', type: 'number', min: 60, max: 1440, description: '一次动作后至少等待这么久，防止重启循环' },
  { key: 'NETDASH_RECOVERY_MAX_REBOOTS_24H', label: '24 小时最多重启次数', group: '网络监控', type: 'number', min: 1, max: 5, description: '达到上限后只通知，不再创建重启计划' },
  { key: 'LUCKY_URL', label: 'Lucky 地址', group: '首页服务', type: 'text', description: 'Lucky 管理 API 根地址' },
  { key: 'LUCKY_OPEN_TOKEN', label: 'Lucky OpenToken', group: '首页服务', type: 'password', sensitive: true, description: '首页状态使用的只读 OpenToken' },
  { key: 'FNMEDIA_SIGN_PREFIX', label: '飞牛影视签名前缀', group: '首页服务', type: 'password', sensitive: true, description: '配置由服务提供的签名前缀' },
  { key: 'FNMEDIA_API_KEY', label: '飞牛影视 API Key', group: '首页服务', type: 'password', sensitive: true, description: '服务端请求签名所需的密钥' },
  { key: 'FNMEDIA_URL', label: '飞牛影视地址', group: '首页服务', type: 'text', description: '飞牛影视独立服务地址，可填写根地址或带 /v 的网页地址' },
  { key: 'FNMEDIA_TOKEN', label: '飞牛影视 Token', group: '首页服务', type: 'password', sensitive: true, description: '可选；配置后优先使用，不再通过账号密码登录' },
  { key: 'FNMEDIA_USERNAME', label: '飞牛影视用户名', group: '首页服务', type: 'text', description: '未配置 Token 时用于服务端自动登录' },
  { key: 'FNMEDIA_PASSWORD', label: '飞牛影视密码', group: '首页服务', type: 'password', sensitive: true, description: '仅在服务端用于登录并缓存令牌，不会返回浏览器' },
  { key: 'LINKWARDEN_URL', label: 'Linkwarden 地址', group: '首页服务', type: 'text', description: 'Linkwarden API 根地址' },
  { key: 'LINKWARDEN_API_KEY', label: 'Linkwarden API Key', group: '首页服务', type: 'password', sensitive: true, description: '只读获取集合、标签和链接统计' },
  { key: 'KARAKEEP_URL', label: 'Karakeep 地址', group: '首页服务', type: 'text', description: 'Karakeep API 根地址' },
  { key: 'KARAKEEP_API_KEY', label: 'Karakeep API Key', group: '首页服务', type: 'password', sensitive: true, description: '只读获取收藏、列表、标签和高亮统计' },
  { key: 'MILOCO_URL', label: 'Miloco 地址', group: '首页服务', type: 'text', description: 'Miloco 管理 API 根地址' },
  { key: 'MILOCO_TOKEN', label: 'Miloco Token', group: '首页服务', type: 'password', sensitive: true, description: '只读获取服务、版本和感知引擎状态' },
  { key: 'PROXMOX_URL', label: 'Proxmox 地址', group: '首页服务', type: 'text', description: 'Proxmox VE API 根地址' },
  { key: 'PROXMOX_TOKEN_ID', label: 'Proxmox Token ID', group: '首页服务', type: 'text', description: '格式通常为 user@realm!token-name' },
  { key: 'PROXMOX_TOKEN_SECRET', label: 'Proxmox Token Secret', group: '首页服务', type: 'password', sensitive: true, description: '只读 Token 的 Secret' },
  { key: 'BARK_KEY', label: 'Bark 推送 Key', group: '通知', type: 'password', sensitive: true, description: '系统内部消息、测速及 NetDash 严重告警使用的默认 Bark 设备 Key' },
  { key: 'BARK_SERVER_URL', label: 'Bark 服务地址', group: '通知', type: 'text', description: '官方服务为 https://api.day.app；自建 bark-server 填写根地址，例如 https://bark.example.com' },
  { key: 'TRUSTED_PROXY_CIDRS', label: '可信反向代理', group: '显示屏', type: 'text', description: '逗号分隔的反向代理地址/网段（Lucky、Traefik 所在网段），用于从 X-Forwarded-For 识别真实来源 IP；同时用于公开 API 限流' },
];

export const NETDASH_SETTING_KEYS = [
  'OPENWRT_ROUTER_URL',
  'OPENWRT_ROUTER_USERNAME',
  'OPENWRT_ROUTER_PASSWORD',
  'NETDASH_MESH_URL',
  'NETDASH_MESH_PASSWORD',
  'NETDASH_MESH_USE_XIAOMI_PASSWORD',
  'XIAOMI_ROUTER_URL',
  'XIAOMI_ROUTER_PASSWORD',
  'ADGUARD_URL',
  'ADGUARD_USERNAME',
  'ADGUARD_PASSWORD',
  'ADGUARD_DOMAIN_FILTER',
  'UPTIMEROBOT_API_KEY',
  'UPTIMEROBOT_STATUS_PAGE_URL',
  'NETDASH_RECOVERY_ENABLED',
  'NETDASH_RECOVERY_DRY_RUN',
  'NETDASH_RECOVERY_MONITOR_IDS',
  'NETDASH_RECOVERY_LOCAL_HEALTH_URLS',
  'NETDASH_RECOVERY_PUBLIC_HOSTS',
  'NETDASH_RECOVERY_MIN_DOWN_MONITORS',
  'NETDASH_RECOVERY_CONFIRMATIONS',
  'NETDASH_RECOVERY_REBOOT_START_HOUR',
  'NETDASH_RECOVERY_REBOOT_END_HOUR',
  'NETDASH_RECOVERY_REBOOT_COOLDOWN_MINUTES',
  'NETDASH_RECOVERY_MAX_REBOOTS_24H',
] as const;

export function isNetDashSettingKey(key: string): boolean {
  return (NETDASH_SETTING_KEYS as readonly string[]).includes(key);
}

export const BARK_KEY_SETTING_KEY = 'BARK_KEY';
export const BARK_SERVER_URL_SETTING_KEY = 'BARK_SERVER_URL';

export const APP_FEATURE_DEFINITIONS: AppFeatureDefinition[] = [
  ...extensionFeatures,
  { key: 'netdash', label: '网络监控大盘', description: '首页显示 NetDash 入口', defaultValue: true },
  { key: 'aiUsage', label: 'AI 用量监控', description: '首页显示 sub2api AI 用量入口', defaultValue: true },
  { key: 'aiConfig', label: 'AI 服务配置', description: '首页显示 AI 配置入口', defaultValue: true },
];

const globalState = globalThis as typeof globalThis & {
  appConfigCache?: {
    settings: StoredSettings;
    loaded: boolean;
    envApplied: boolean;
    loading: Promise<StoredSettings> | null;
  };
};

function getDefaultSettings(): StoredSettings {
  return { env: {}, features: {} };
}

function normalizeSettings(value: unknown): StoredSettings {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const env = raw.env && typeof raw.env === 'object' ? raw.env as Record<string, unknown> : {};
  const features = raw.features && typeof raw.features === 'object' ? raw.features as Record<string, unknown> : {};
  return {
    env: Object.fromEntries(
      APP_SETTING_DEFINITIONS
        .filter((definition) => Object.prototype.hasOwnProperty.call(env, definition.key))
        .map((definition) => [definition.key, env[definition.key] as string | number | boolean]),
    ),
    features: Object.fromEntries(
      APP_FEATURE_DEFINITIONS
        .filter((definition) => typeof features[definition.key] === 'boolean')
        .map((definition) => [definition.key, features[definition.key] as boolean]),
    ),
  };
}

function getCache() {
  globalState.appConfigCache ??= { settings: getDefaultSettings(), loaded: false, envApplied: false, loading: null };
  return globalState.appConfigCache;
}

async function loadSettings(): Promise<StoredSettings> {
  const cache = getCache();
  if (cache.loaded) return cache.settings;
  if (cache.loading) return cache.loading;
  cache.loading = (async () => {
    try {
      const value = await getRepositories().appConfig.getJson(CONFIG_KEY);
      cache.settings = normalizeSettings(value);
    } catch (error) {
      console.error('读取应用配置失败，使用空配置:', error);
      cache.settings = getDefaultSettings();
    } finally {
      cache.loaded = true;
    }
    return cache.settings;
  })().finally(() => {
    cache.loading = null;
  });
  return cache.loading;
}

function getDefaultValue(definition: AppSettingDefinition): string | number | boolean | '' {
  if (Object.hasOwn(extensionDefaults, definition.key)) return extensionDefaults[definition.key];
  if (definition.key === 'NETDASH_MESH_USE_XIAOMI_PASSWORD') return false;
  if (definition.key === 'NETDASH_RECOVERY_ENABLED') return false;
  if (definition.key === 'NETDASH_RECOVERY_DRY_RUN') return true;
  if (definition.key === 'NETDASH_RECOVERY_MIN_DOWN_MONITORS') return 2;
  if (definition.key === 'NETDASH_RECOVERY_CONFIRMATIONS') return 3;
  if (definition.key === 'NETDASH_RECOVERY_REBOOT_START_HOUR') return 0;
  if (definition.key === 'NETDASH_RECOVERY_REBOOT_END_HOUR') return 7;
  if (definition.key === 'NETDASH_RECOVERY_REBOOT_COOLDOWN_MINUTES') return 360;
  if (definition.key === 'NETDASH_RECOVERY_MAX_REBOOTS_24H') return 2;
  if (definition.key === 'BARK_SERVER_URL') return 'https://api.day.app';
  return '';
}

function parseNumber(value: unknown, definition: AppSettingDefinition): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return typeof definition.min === 'number' ? definition.min : 0;
  return Math.min(definition.max ?? Number.MAX_SAFE_INTEGER, Math.max(definition.min ?? Number.MIN_SAFE_INTEGER, Math.floor(parsed)));
}

function resolveEnvironment(definition: AppSettingDefinition, settings: StoredSettings) {
  return Object.prototype.hasOwnProperty.call(settings.env, definition.key)
    ? settings.env[definition.key]
    : getDefaultValue(definition);
}

function maskValue(value: string): string {
  if (!value) return '';
  if (value.length <= 7) return '*'.repeat(value.length);
  return `${value.slice(0, 3)}${'*'.repeat(value.length - 7)}${value.slice(-4)}`;
}

/** 敏感值写入前加密；明文模式（无 key + ALLOW_PLAINTEXT_SECRETS）下记录高风险警告。 */
function protectSecret(definition: AppSettingDefinition, value: string): string {
  if (!definition.sensitive) return value;
  warnPlaintextSecrets('app-config');
  return encryptSecret(value);
}

/** 敏感值读取时解密（兼容迁移期明文）。 */
function revealSecret(value: string): string {
  if (!value || !isEncryptedSecret(value)) return value;
  try {
    return decryptSecret(value);
  } catch (error) {
    console.error('敏感配置解密失败:', error instanceof Error ? error.message : error);
    return '';
  }
}

export async function getAppSettingsForDisplay() {
  const settings = await loadSettings();
  return {
    settings: APP_SETTING_DEFINITIONS.map((definition) => {
      const rawValue = resolveEnvironment(definition, settings);
      const stringValue = String(rawValue ?? '');
      return {
        ...definition,
        value: definition.key === 'XIAOMI_ROUTER_PASSWORD'
          ? (revealSecret(stringValue) ? '********' : '')
          : definition.sensitive ? maskValue(revealSecret(stringValue)) : rawValue,
        source: Object.prototype.hasOwnProperty.call(settings.env, definition.key)
          ? 'database'
          : 'default',
        overridden: Object.prototype.hasOwnProperty.call(settings.env, definition.key),
      };
    }),
    features: APP_FEATURE_DEFINITIONS.map((definition) => ({
      ...definition,
      value: settings.features[definition.key] ?? definition.defaultValue,
      overridden: Object.prototype.hasOwnProperty.call(settings.features, definition.key),
    })),
  };
}

export async function getNetDashSettingsForDisplay() {
  const { settings } = await getAppSettingsForDisplay();
  return settings.filter((setting) => isNetDashSettingKey(setting.key));
}

export async function getBarkConfigForDisplay() {
  const { settings } = await getAppSettingsForDisplay();
  const key = settings.find((setting) => setting.key === BARK_KEY_SETTING_KEY) ?? null;
  const server = settings.find((setting) => setting.key === BARK_SERVER_URL_SETTING_KEY) ?? null;
  const maskedValue = typeof key?.value === 'string' ? key.value : '';
  return {
    configured: maskedValue.length > 0,
    maskedValue,
    source: key?.source ?? 'default',
    overridden: key?.overridden ?? false,
    serverUrl: typeof server?.value === 'string' && server.value ? server.value : 'https://api.day.app',
    serverSource: server?.source ?? 'default',
    serverOverridden: server?.overridden ?? false,
  };
}

/** 获取应用当前生效配置；敏感值在服务端解密，不向客户端返回明文。 */
export async function getResolvedAppSetting(
  key: string,
): Promise<string | number | boolean | ''> {
  const definition = APP_SETTING_DEFINITIONS.find((item) => item.key === key);
  if (!definition) throw new Error('不支持的配置项');
  const settings = await loadSettings();
  const value = resolveEnvironment(definition, settings);
  if (!definition.sensitive || typeof value !== 'string') return value;
  return revealSecret(value);
}

export async function getAppFeatureFlags(): Promise<Record<string, boolean>> {
  const settings = await loadSettings();
  return Object.fromEntries(APP_FEATURE_DEFINITIONS.map((definition) => [
    definition.key,
    settings.features[definition.key] ?? definition.defaultValue,
  ]));
}

export async function applyAppConfigEnvOverrides(force = false): Promise<void> {
  const cache = getCache();
  if (!force && cache.loaded && cache.envApplied) return;
  const settings = await loadSettings();
  APP_SETTING_DEFINITIONS.forEach((definition) => {
    const value = resolveEnvironment(definition, settings);
    if (value === '' || value === undefined || value === null) {
      delete process.env[definition.key];
    } else {
      process.env[definition.key] = definition.sensitive ? revealSecret(String(value)) : String(value);
    }
  });
  cache.envApplied = true;
}

async function saveSettings(settings: StoredSettings): Promise<void> {
  await getRepositories().appConfig.upsertJson(CONFIG_KEY, settings as JsonValue);
  const cache = getCache();
  cache.settings = settings;
  cache.loaded = true;
  cache.envApplied = false;
  await applyAppConfigEnvOverrides(true);
}

function applySettingUpdate(settings: StoredSettings, key: unknown, value: unknown): void {
  if (typeof key !== 'string') throw new Error('配置 key 无效');
  const definition = APP_SETTING_DEFINITIONS.find((item) => item.key === key);
  if (!definition) throw new Error('不支持的配置项');
  if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${definition.label} 必须是布尔值`);
    settings.env[key] = value;
  } else if (definition.type === 'number') {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error(`${definition.label} 必须是数字`);
    settings.env[key] = parseNumber(parsed, definition);
  } else {
    if (typeof value !== 'string') throw new Error(`${definition.label} 必须是文本`);
    if (definition.key === 'XIAOMI_ROUTER_URL' && value.trim()) {
      let url: URL;
      try {
        url = new URL(value.trim());
      } catch {
        throw new Error('小米路由器地址必须是 HTTP 或 HTTPS 根地址');
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new Error('小米路由器地址必须是 HTTP 或 HTTPS 根地址，不能包含账号、路径或参数');
      }
    }
    if (definition.key === 'XIAOMI_ROUTER_PASSWORD') {
      // 空值保持原密码；密码首尾空格可能是有效字符，不能 trim。
      if (value) settings.env[key] = encryptSecret(value);
      return;
    }
    const trimmed = value.trim();
    if (trimmed) settings.env[key] = protectSecret(definition, trimmed);
    else delete settings.env[key];
  }
}

export async function updateAppSettings(updates: ReadonlyArray<{ key: unknown; value: unknown }>): Promise<void> {
  const current = await loadSettings();
  const settings: StoredSettings = {
    env: { ...current.env },
    features: { ...current.features },
  };
  for (const update of updates) applySettingUpdate(settings, update.key, update.value);
  await saveSettings(settings);
  if (updates.some(({ key }) => typeof key === 'string' && key.startsWith('OPENWRT_ROUTER_'))) {
    invalidateNetDashCache(
      NETDASH_CACHE_KEYS.openwrt,
      NETDASH_CACHE_KEYS.nikki,
      NETDASH_CACHE_KEYS.chinadns,
      NETDASH_CACHE_KEYS.flows,
      NETDASH_CACHE_KEYS.mihomoController,
      NETDASH_CACHE_KEYS.proxyDetails,
      NETDASH_CACHE_KEYS.aggregate,
    );
  }
  if (updates.some(({ key }) => typeof key === 'string' && key.startsWith('XIAOMI_ROUTER_'))) {
    invalidateNetDashCache(NETDASH_CACHE_KEYS.xiaomi, NETDASH_CACHE_KEYS.aggregate);
  }
  if (updates.some(({ key }) => typeof key === 'string' && key.startsWith('ADGUARD_'))) {
    invalidateNetDashCache(NETDASH_CACHE_KEYS.adguard, NETDASH_CACHE_KEYS.aggregate);
  }
}

export async function updateAppSetting(key: unknown, value: unknown): Promise<void> {
  await updateAppSettings([{ key, value }]);
}

export async function resetAppSetting(key: unknown): Promise<void> {
  if (typeof key !== 'string' || !APP_SETTING_DEFINITIONS.some((item) => item.key === key)) {
    throw new Error('不支持的配置项');
  }
  const settings = await loadSettings();
  delete settings.env[key];
  await saveSettings(settings);
}

export async function updateAppFeature(key: unknown, value: unknown): Promise<void> {
  if (typeof key !== 'string' || !APP_FEATURE_DEFINITIONS.some((item) => item.key === key)) {
    throw new Error('不支持的功能开关');
  }
  if (typeof value !== 'boolean') throw new Error('功能开关必须是布尔值');
  const settings = await loadSettings();
  settings.features[key] = value;
  await saveSettings(settings);
}

export async function resetAppFeature(key: unknown): Promise<void> {
  if (typeof key !== 'string' || !APP_FEATURE_DEFINITIONS.some((item) => item.key === key)) {
    throw new Error('不支持的功能开关');
  }
  const settings = await loadSettings();
  delete settings.features[key];
  await saveSettings(settings);
}

export function invalidateAppConfigCache(): void {
  const cache = getCache();
  cache.loaded = false;
  cache.envApplied = false;
  cache.loading = null;
}
