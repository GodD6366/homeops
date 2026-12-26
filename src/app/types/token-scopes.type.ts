import { extensionScopes, extensionScopeGroups, assistantReadScopes } from '@/plugins/installed';
/**
 * API Token scopes 的单一事实源（服务端校验与客户端 UI 共用）。
 * 新增 scope 时只需修改此清单；OWNER 与 `*` 不受 scope 限制。
 */

export const TOKEN_SCOPES = [
  ...extensionScopes,
  '*',
  'admin:features',
  'admin:settings',
  'admin:tokens',
  'admin:backups',
  'home:widgets:read',
  'home:services:write',
  'smartHome:read',
  'netdash:read',
  'netdash:write',
  'aiUsage:read',
  'aiConfig:read',
  'aiConfig:write',
  'backup:read',
  'backup:write',
] as const;

export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** MCP 接入页签发 Token 的默认名称（与旧 homeops-agent 区分，避免误覆盖或自动提权旧 Token）。 */
export const HOMEOPS_MCP_TOKEN_NAME = 'homeops-mcp' as const;

/** MCP Token 默认全权限（清楚告知用户，且可在签发前任意缩小）。 */
export const MCP_DEFAULT_FULL_SCOPES: readonly TokenScope[] = ['*'];

/** 日常助手的推荐权限范围。首页服务卡片可写（仅服务目录配置），其他业务仅查询，不授予凭据管理或网络控制权限。 */
export const OPENCLAW_MCP_SCOPES: readonly TokenScope[] = [
  ...assistantReadScopes,
  'home:widgets:read',
  'home:services:write',
  'netdash:read',
  'aiUsage:read',
  'backup:read',
];

/** 纯只读查询权限集合（零写操作）。 */
export const MCP_READONLY_SCOPES: readonly TokenScope[] = TOKEN_SCOPES.filter(
  (scope): scope is TokenScope => scope.endsWith(':read'),
);

export interface TokenScopeItem {
  scope: TokenScope;
  label: string;
  write: boolean;
}

export interface TokenScopeGroup {
  id: string;
  label: string;
  description: string;
  items: readonly TokenScopeItem[];
}

/** 按业务域分组的细粒度 scope 目录（不含 `*`，供 MCP 接入页与 Token 管理页共用）。 */
export const TOKEN_SCOPE_GROUPS: readonly TokenScopeGroup[] = [
  ...extensionScopeGroups,
  {
    id: 'home',
    label: '首页目录',
    description: '首页服务卡片、分组与数据 Widget',
    items: [
      { scope: 'home:widgets:read', label: '查询目录与 Widget', write: false },
      { scope: 'home:services:write', label: '增删改服务卡片', write: true },
    ],
  },
  {
    id: 'smartHome',
    label: '智能家居',
    description: '家庭环境、能源、维护待办与设备状态',
    items: [{ scope: 'smartHome:read', label: '查看智能家居数据', write: false }],
  },
  {
    id: 'netdash',
    label: '网络监控',
    description: 'iKuai / AdGuard / Surge 状态、异常、设备与路由操作',
    items: [
      { scope: 'netdash:read', label: '查看网络状态与设备', write: false },
      { scope: 'netdash:write', label: '执行限速、重启等写操作', write: true },
    ],
  },
  {
    id: 'aiUsage',
    label: 'AI 用量',
    description: '账号配额、费用汇总与趋势分析',
    items: [{ scope: 'aiUsage:read', label: '查看 AI 用量与分析', write: false }],
  },
  {
    id: 'aiConfig',
    label: 'AI 服务配置',
    description: '模型服务地址与连通性配置',
    items: [
      { scope: 'aiConfig:read', label: '查看模型配置（脱敏）', write: false },
      { scope: 'aiConfig:write', label: '修改模型配置', write: true },
    ],
  },
  {
    id: 'backup',
    label: '备份与恢复',
    description: '加密备份归档、保留策略与恢复命令',
    items: [
      { scope: 'backup:read', label: '查看备份清单与策略', write: false },
      { scope: 'backup:write', label: '触发或删除备份', write: true },
    ],
  },
  {
    id: 'admin',
    label: '系统管理',
    description: '高敏感权限：功能开关、系统设置、Token 凭据与备份管理',
    items: [
      { scope: 'admin:features', label: '管理功能开关', write: true },
      { scope: 'admin:settings', label: '读写全局系统设置', write: true },
      { scope: 'admin:tokens', label: '签发与吊销 API Token', write: true },
      { scope: 'admin:backups', label: '管理员备份恢复操作', write: true },
    ],
  },
];

/** 归一化 scopes：去重保序；只要包含 `*` 则统一收敛为 `['*']`。 */
export function normalizeTokenScopes(scopes: readonly TokenScope[]): TokenScope[] {
  const unique = [...new Set(scopes)];
  if (unique.includes('*')) return ['*'];
  return unique;
}

/** 是否具备全权限 `*`。 */
export function isFullAccessScopes(scopes: readonly string[]): boolean {
  return scopes.includes('*');
}

/**
 * 防止受限旧 Token 提权：
 * - OWNER 或携带 `*` 的调用方可签发任意合法 scope（含 `*`）。
 * - 其余受限 Token 只能签发自身已持有的 scope 子集，绝不能借签发新 Token 扩大权限。
 */
export function findDisallowedScopes(
  caller: { isOwner: boolean; scopes: readonly string[] },
  requested: readonly string[],
): string[] {
  if (caller.isOwner || caller.scopes.includes('*')) return [];
  const allowed = new Set(caller.scopes);
  return [...new Set(requested.filter((scope) => !allowed.has(scope)))];
}
