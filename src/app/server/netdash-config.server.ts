import { getRepositories } from '@/app/server/repositories';
import { isIpExcluded, normalizeIpRule } from '@/app/server/ip-rules.server';
import type { JsonValue } from '@/app/server/repositories/types';

import {
  getNetDashCachedResult,
  invalidateNetDashCache,
  NETDASH_CACHE_KEYS,
  setNetDashCachedResult,
} from '@/app/server/netdash-cache.server';

export const NETDASH_RULE_IDS = [
  'source-health',
  'router-load',
  'nikki-status',
  'chinadns-status',
  'adguard-protection',
  'adguard-quality',
  'network-services',
] as const;

export type NetDashRuleId = (typeof NETDASH_RULE_IDS)[number];

export const NETDASH_RULE_SEVERITIES = ['auto', 'info', 'warning', 'critical'] as const;
export type NetDashRuleSeverity = (typeof NETDASH_RULE_SEVERITIES)[number];

export const NETDASH_SECTION_IDS = [
  'anomaly-center',
  'wan-traffic',
  'network-sla',
  'network-services',
  'recent-devices',
  'xiaomi-panel',
  'adguard-panel',
  'chinadns-panel',
  'nikki-panel',
] as const;

export type NetDashSectionId = (typeof NETDASH_SECTION_IDS)[number];

/** 主路由固定使用 OpenWrt（独立小米 Mesh 另行读取）。 */
export const ROUTER_SOURCES = ['openwrt'] as const;
export type RouterSource = (typeof ROUTER_SOURCES)[number];

export const ROUTER_SOURCE_LABELS: Record<RouterSource, string> = {
  openwrt: 'OpenWrt',
};

export interface NetDashConfig {
  /** 主路由数据源（固定为 OpenWrt）。 */
  routerSource: RouterSource;
  showAnomalyCenter: boolean;
  enabledRules: Record<NetDashRuleId, boolean>;
  ruleSeverities: Record<NetDashRuleId, NetDashRuleSeverity>;
  enabledSections: Record<NetDashSectionId, boolean>;
}

// 保留旧名称，供已有接口调用方平滑升级。
export type NetDashAnomalyConfig = NetDashConfig;

const CONFIG_KEY = 'anomaly-rules';

export const DEFAULT_NETDASH_CONFIG: NetDashConfig = {
  routerSource: 'openwrt',
  showAnomalyCenter: true,
  enabledRules: Object.fromEntries(NETDASH_RULE_IDS.map((ruleId) => [ruleId, true])) as Record<NetDashRuleId, boolean>,
  ruleSeverities: Object.fromEntries(NETDASH_RULE_IDS.map((ruleId) => [ruleId, 'auto'])) as Record<NetDashRuleId, NetDashRuleSeverity>,
  enabledSections: Object.fromEntries(NETDASH_SECTION_IDS.map((sectionId) => [sectionId, true])) as Record<NetDashSectionId, boolean>,
};

export const DEFAULT_NETDASH_ANOMALY_CONFIG = DEFAULT_NETDASH_CONFIG;

const MAC_ADDRESS_PATTERN = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

// IP 规则解析/匹配已抽到通用模块，这里只保留 NetDash 原有导出名。
export { isIpExcluded as isNetDashIpExcluded, normalizeIpRule as normalizeNetDashIpRule };

export function normalizeNetDashMac(value: string): string | null {
  const normalized = value.trim().replace(/-/g, ':').toUpperCase();
  return MAC_ADDRESS_PATTERN.test(normalized) ? normalized : null;
}

export function isNetDashMacIncluded(macAddress: string, includedMacs: string[]): boolean {
  const normalized = normalizeNetDashMac(macAddress);
  return normalized !== null && includedMacs.some((mac) => normalizeNetDashMac(mac) === normalized);
}

function normalizeConfig(value: unknown): NetDashConfig {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const enabledRules = raw.enabledRules && typeof raw.enabledRules === 'object'
    ? raw.enabledRules as Record<string, unknown>
    : {};
  const ruleSeverities = raw.ruleSeverities && typeof raw.ruleSeverities === 'object'
    ? raw.ruleSeverities as Record<string, unknown>
    : {};
  const enabledSections = raw.enabledSections && typeof raw.enabledSections === 'object'
    ? raw.enabledSections as Record<string, unknown>
    : {};
  // 主路由已固定为 OpenWrt，忽略历史库中残留的 xiaomi 切换值。
  const routerSource: RouterSource = DEFAULT_NETDASH_CONFIG.routerSource;

  const normalizedSections = Object.fromEntries(NETDASH_SECTION_IDS.map((sectionId) => [
    sectionId,
    typeof enabledSections[sectionId] === 'boolean'
      ? enabledSections[sectionId]
      : DEFAULT_NETDASH_CONFIG.enabledSections[sectionId],
  ])) as Record<NetDashSectionId, boolean>;

  return {
    routerSource,
    showAnomalyCenter: typeof raw.showAnomalyCenter === 'boolean'
      ? raw.showAnomalyCenter
      : DEFAULT_NETDASH_CONFIG.showAnomalyCenter,
    enabledRules: Object.fromEntries(NETDASH_RULE_IDS.map((ruleId) => [
      ruleId,
      typeof enabledRules[ruleId] === 'boolean'
        ? enabledRules[ruleId]
        : DEFAULT_NETDASH_CONFIG.enabledRules[ruleId],
    ])) as Record<NetDashRuleId, boolean>,
    ruleSeverities: Object.fromEntries(NETDASH_RULE_IDS.map((ruleId) => {
      const severity = ruleSeverities[ruleId];
      return [
        ruleId,
        typeof severity === 'string' && NETDASH_RULE_SEVERITIES.includes(severity as NetDashRuleSeverity)
          ? severity
          : DEFAULT_NETDASH_CONFIG.ruleSeverities[ruleId],
      ];
    })) as Record<NetDashRuleId, NetDashRuleSeverity>,
    enabledSections: normalizedSections,
  };
}

export async function getNetDashConfig(): Promise<NetDashConfig> {
  return getNetDashCachedResult(
    NETDASH_CACHE_KEYS.anomalyConfig,
    Number.POSITIVE_INFINITY,
    async () => {
      try {
        const value = await getRepositories().netdash.getConfigJson(CONFIG_KEY);
        return normalizeConfig(value);
      } catch (error) {
        console.error('读取 NetDash 配置失败:', error);
        return DEFAULT_NETDASH_CONFIG;
      }
    },
  );
}

export async function saveNetDashConfig(value: unknown): Promise<NetDashConfig> {
  const config = normalizeConfig(value);
  await getRepositories().netdash.upsertConfigJson(CONFIG_KEY, config as unknown as JsonValue);
  setNetDashCachedResult(
    NETDASH_CACHE_KEYS.anomalyConfig,
    config,
    Number.POSITIVE_INFINITY,
  );
  invalidateNetDashCache(
    NETDASH_CACHE_KEYS.aggregate,
    NETDASH_CACHE_KEYS.xiaomi,
    NETDASH_CACHE_KEYS.openwrt,
    NETDASH_CACHE_KEYS.nikki,
    NETDASH_CACHE_KEYS.chinadns,
  );
  return config;
}

export const getNetDashAnomalyConfig = getNetDashConfig;
export const saveNetDashAnomalyConfig = saveNetDashConfig;
