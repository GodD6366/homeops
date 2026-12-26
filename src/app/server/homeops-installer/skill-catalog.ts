import { extensionSkills } from '@/plugins/installed';
/**
 * HOMEOPS skill 的模块目录（单一事实源）：
 * 本地安装器（scripts/install-skills.ts）、外部一键安装脚本（bundle）与
 * homeops CLI 的 env 键约定共用同一份 domain/suffix/scope 映射。
 *
 * 安装产物只有一个 skill（`skills/homeops/`），这里每条对应它内部的一个模块，
 * 同时也是“一个模块一个最小 scope Token”的拆分单位。
 *
 * 增删一个可调用域时，同时改能力注册表 `src/app/server/capabilities/`、本目录和
 * `skills/homeops/SKILL.md`。`homeops-skills.test.ts` 核对三者的域集合。
 */

export interface SkillModule {
  name: string;
  domain: string;
  /** homeops CLI 的 per-module 环境变量后缀：HOMEOPS_<SUFFIX>_API_TOKEN。 */
  suffix: string;
  scopes: readonly string[];
}

/** 唯一 skill 的目录名与 frontmatter name（安装器、bundle 与测试共用）。 */
export const HOMEOPS_SKILL_NAME = 'homeops';

export const HOMEOPS_SKILL_MODULES: readonly SkillModule[] = [
  ...extensionSkills,
  { name: 'homeops-home', domain: 'home', suffix: 'HOME', scopes: ['home:widgets:read', 'home:services:write'] },
  // 网络监控、Tailscale 状态、设备策略与基础设施复用 netdash 域，读写按工具声明分别授权。
  // SSH 一键接入仅限管理页面的 admin:settings 权限，读取主机清单不授予接入权限。
  { name: 'homeops-netdash', domain: 'netdash', suffix: 'NETDASH', scopes: ['netdash:read', 'netdash:write'] },
  { name: 'homeops-ai-usage', domain: 'aiUsage', suffix: 'AI_USAGE', scopes: ['aiUsage:read'] },
  // smartHome:read 可查家电、全图层只读分享的期限和实时开关。凭证、链接管理及家电操作仅对所有者户型页开放。
  { name: 'homeops-smart-home', domain: 'smartHome', suffix: 'SMART_HOME', scopes: ['smartHome:read'] },
  { name: 'homeops-ai-config', domain: 'aiConfig', suffix: 'AI_CONFIG', scopes: ['aiConfig:read', 'aiConfig:write'] },
  { name: 'homeops-backup', domain: 'backup', suffix: 'BACKUP', scopes: ['backup:read', 'backup:write'] },
  { name: 'homeops-features', domain: 'features', suffix: 'FEATURES', scopes: ['admin:features'] },
  { name: 'homeops-security', domain: 'security', suffix: 'SECURITY', scopes: ['admin:tokens'] },
] as const;

export function findSkillModule(name: string): SkillModule | undefined {
  return HOMEOPS_SKILL_MODULES.find((entry) => entry.name === name);
}

/** 合并后的单个 Agent Token 名称（两个安装器与一键安装包共用）。 */
export const HOMEOPS_AGENT_TOKEN_NAME = 'homeops-agent';

/** 单 Token 写入的通用环境变量键；CLI 对任意域回退到它。 */
export const HOMEOPS_AGENT_TOKEN_ENV = 'HOMEOPS_API_TOKEN';

/** 所选模块的 scope 并集（去重、保序）——单 Token 的授权范围。 */
export function unionModuleScopes(modules: readonly SkillModule[]): string[] {
  return [...new Set(modules.flatMap((entry) => entry.scopes))];
}

/** 已下线模块的环境变量后缀。安装时仍清理，避免旧键抢在 HOMEOPS_API_TOKEN 前面。 */
const RETIRED_MODULE_SUFFIXES = ['AWTRIX', 'TICKETS', 'ARTIFACTS'] as const;

/** 旧版 per-module 环境变量键：安装时清理，避免旧键抢在 HOMEOPS_API_TOKEN 前面生效。 */
export function legacyModuleEnvKeys(): string[] {
  return [...HOMEOPS_SKILL_MODULES.map((entry) => entry.suffix), ...RETIRED_MODULE_SUFFIXES]
    .map((suffix) => `HOMEOPS_${suffix}_API_TOKEN`);
}
