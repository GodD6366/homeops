import { z } from 'zod';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import {
  DEFAULT_CLASH_TEST_TIMEOUT_MS,
  getClashOverview,
  getClashRules,
  reloadClashConfig,
  selectClashProxy,
  setClashMode,
  switchNikkiProfile,
  testClashGroupDelay,
  testClashProxyDelay,
  unpinClashGroup,
  updateClashProxyProvider,
  updateClashRuleProvider,
  updateNikkiSubscription,
  validateClashConfig,
} from '@/app/server/netdash-clash.server';

const groupsQuerySchema = z.object({
  query: z.string().trim().max(120).optional().describe('按策略组或当前节点名称关键字筛选'),
  type: z.string().trim().max(40).optional().describe('按策略组类型筛选（如 Selector、URLTest、Fallback）'),
});

const rulesQuerySchema = z.object({
  query: z.string().trim().max(160).optional().describe('按匹配域名/IP/策略关键字搜索'),
  type: z.string().trim().max(64).optional().describe('按规则类型筛选（如 DomainSuffix、RuleSet、IPCIDR）'),
  proxy: z.string().trim().max(128).optional().describe('按目标策略组或动作筛选'),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(200).default(50),
});

const delayTestSchema = z.object({
  targetType: z.enum(['proxy', 'group']).describe('测速目标类型：proxy 单节点或 group 策略组'),
  name: z.string().trim().min(1).max(160).describe('节点名称或策略组名称'),
  url: z.string().trim().max(2048).optional().describe('自定义测速 URL（公网 HTTP/HTTPS）'),
  timeoutMs: z.number().int().min(1000).max(15_000).default(DEFAULT_CLASH_TEST_TIMEOUT_MS),
});

const selectProxySchema = z.object({
  group: z.string().trim().min(1).max(160).describe('目标策略组名称'),
  proxy: z.string().trim().min(1).max(160).optional().describe('目标节点名称；unpin=true 时可省略'),
  unpin: z.boolean().default(false).describe('是否解除 URLTest/Fallback 策略组的手动锁定'),
  confirm: confirmField('切换代理节点会改变出口路由，必须显式确认，值为 CONFIRM'),
});

const setModeSchema = z.object({
  mode: z.enum(['rule', 'global', 'direct']).describe('运行模式：rule 规则分流 / global 全局代理 / direct 全部直连'),
  persistToUci: z.boolean().default(true).describe('是否同步持久化到 OpenWrt Nikki UCI 配置'),
  confirm: confirmField('切换全网运行模式会立即影响分流策略，必须显式确认，值为 CONFIRM'),
});

const updateSubscriptionSchema = z.object({
  targetType: z.enum(['nikki-subscription', 'proxy-provider', 'rule-provider'])
    .describe('更新目标：nikki-subscription（Nikki UCI 订阅）/ proxy-provider / rule-provider'),
  id: z.string().trim().min(1).max(160).describe('Nikki 订阅 sectionId 或 Mihomo provider 名称'),
  reloadAfter: z.boolean().default(false).describe('仅 nikki-subscription 生效：更新激活订阅后是否重载 Nikki'),
  healthcheck: z.boolean().default(false).describe('仅 proxy-provider 生效：更新后是否触发健康测速'),
  confirm: confirmField('触发远程订阅或规则集更新必须显式确认，值为 CONFIRM'),
});

const switchProfileSchema = z.object({
  profile: z.string().trim().min(1).max(160).describe('目标配置标识：subscription:<sectionId> 或 file:<filename>'),
  confirm: confirmField('切换 Nikki 生效配置会重载代理核心，失败将自动回滚，必须显式确认，值为 CONFIRM'),
});

const reloadSchema = z.object({
  strategy: z.enum(['hot', 'nikki-reload', 'nikki-restart']).default('hot')
    .describe('hot 热重载 / nikki-reload 合成配置并重载 Nikki / nikki-restart 完整重启服务'),
  validateFirst: z.boolean().default(true).describe('hot 模式下重载前是否先执行 mihomo -t 预检'),
  confirm: confirmField('重载或重启代理配置会短暂影响连接，必须显式确认，值为 CONFIRM'),
});

/**
 * Nikki / Mihomo / Clash 管控能力定义（复用 netdash 域与 netdash:read / netdash:write 权限）。
 */
export const netdashClashCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash',
    verb: 'clash_overview',
    title: 'Nikki/Clash 运行概览',
    description: '读取 Nikki 与 Mihomo 运行状态、运行模式、版本、策略组数量、订阅与规则统计（脱敏，不含密钥或原始订阅链接）。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      const snapshot = await getClashOverview(false);
      return {
        sampledAt: snapshot.sampledAt,
        controllerReachable: snapshot.controllerReachable,
        mihomoVersion: snapshot.mihomoVersion,
        runtime: snapshot.runtime,
        nikki: snapshot.nikki,
        groupCount: snapshot.groups.length,
        nodeCount: snapshot.nodes.filter((node) => !node.isGroup).length,
        subscriptionCount: snapshot.subscriptions.length,
        proxyProviderCount: snapshot.proxyProviders.length,
        rulesSummary: snapshot.rulesSummary,
        warnings: snapshot.warnings,
      };
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_groups',
    title: 'Clash 策略组与节点状态',
    description: '列出 Mihomo 策略组、当前选中节点、解析出口与最新延迟（支持按名称或类型筛选）。',
    inputSchema: groupsQuerySchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const { query, type } = params as z.infer<typeof groupsQuerySchema>;
      const snapshot = await getClashOverview(false);
      const search = (query ?? '').trim().toLowerCase();
      const typeFilter = (type ?? '').trim().toLowerCase();
      const groups = snapshot.groups.filter((group) => {
        if (typeFilter && group.type.toLowerCase() !== typeFilter) return false;
        if (!search) return true;
        return (
          group.name.toLowerCase().includes(search)
          || group.now.toLowerCase().includes(search)
          || (group.resolvedNode ?? '').toLowerCase().includes(search)
        );
      });
      return {
        sampledAt: snapshot.sampledAt,
        controllerReachable: snapshot.controllerReachable,
        mode: snapshot.runtime.mode,
        groups,
        warnings: snapshot.warnings,
      };
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_subscriptions',
    title: 'Nikki 订阅与代理提供者',
    description: '读取 Nikki UCI 订阅（脱敏 URL 与流量/过期信息）、本地配置文件与 Mihomo 代理提供者状态。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      const snapshot = await getClashOverview(false);
      return {
        sampledAt: snapshot.sampledAt,
        activeProfile: snapshot.nikki.activeProfile,
        subscriptions: snapshot.subscriptions,
        profileFiles: snapshot.profileFiles,
        proxyProviders: snapshot.proxyProviders.map((provider) => ({
          name: provider.name,
          vehicleType: provider.vehicleType,
          updatedAt: provider.updatedAt,
          nodeCount: provider.nodeCount,
          aliveCount: provider.aliveCount,
          testUrl: provider.testUrl,
          subscriptionInfo: provider.subscriptionInfo,
        })),
        warnings: snapshot.warnings,
      };
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_rules',
    title: 'Clash 分流规则查询',
    description: '分页检索 Mihomo 生效分流规则、规则集提供者与 Nikki UCI 自定义规则。',
    inputSchema: rulesQuerySchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof rulesQuerySchema>;
      return getClashRules(input);
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_delay_test',
    title: 'Clash 代理延迟测速',
    description: '通过 Mihomo 控制器对单个代理节点或整个策略组发起实时延迟测速（只读探测，不改配置）。',
    inputSchema: delayTestSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof delayTestSchema>;
      if (input.targetType === 'group') {
        return testClashGroupDelay({ group: input.name, url: input.url, timeoutMs: input.timeoutMs });
      }
      return testClashProxyDelay({ name: input.name, url: input.url, timeoutMs: input.timeoutMs });
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_validate_config',
    title: 'Nikki/Mihomo 配置预检',
    description: '执行只读配置校验（mihomo -t、激活配置存在性与控制器连通性检查），不修改设备配置。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      return validateClashConfig();
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_select_proxy',
    title: '切换 Clash 策略组节点',
    description: '切换指定策略组的选中节点（或解除 URLTest/Fallback 手动固定节点），写入后回读校验。',
    inputSchema: selectProxySchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    confirmLabel: '切换代理节点会改变匹配该策略组的流量出口，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof selectProxySchema>;
      if (input.unpin) {
        return unpinClashGroup(input.group);
      }
      if (!input.proxy) {
        throw new Error('切换节点时必须提供 proxy 参数');
      }
      return selectClashProxy({ group: input.group, proxy: input.proxy });
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_set_mode',
    title: '切换 Clash 运行模式',
    description: '切换 Mihomo 运行模式（rule / global / direct）并校验生效，默认同步写入 Nikki UCI。',
    inputSchema: setModeSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    confirmLabel: '切换运行模式会影响全网代理分流行为，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof setModeSchema>;
      return setClashMode({ mode: input.mode, persistToUci: input.persistToUci });
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_update_subscription',
    title: '更新 Nikki 订阅或规则集',
    description: '触发 Nikki UCI 订阅更新、Mihomo 代理提供者更新或规则集提供者更新。',
    inputSchema: updateSubscriptionSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    confirmLabel: '更新远程订阅或规则集会拉取上游配置数据，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof updateSubscriptionSchema>;
      if (input.targetType === 'nikki-subscription') {
        return updateNikkiSubscription({ sectionId: input.id, reloadAfter: input.reloadAfter });
      }
      if (input.targetType === 'proxy-provider') {
        return updateClashProxyProvider({ name: input.id, healthcheck: input.healthcheck });
      }
      return updateClashRuleProvider(input.id);
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_switch_profile',
    title: '切换 Nikki 生效配置',
    description: '切换 Nikki 激活订阅或本地 YAML 配置文件并重载，核心异常时自动回滚至原配置。',
    inputSchema: switchProfileSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    confirmLabel: '切换生效配置将重载代理核心并短时重置连接，失败将自动回滚，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof switchProfileSchema>;
      return switchNikkiProfile(input.profile);
    },
  },
  {
    domain: 'netdash',
    verb: 'clash_reload',
    title: '重载 Nikki/Mihomo 配置',
    description: '执行 Mihomo 热重载（可选先 mihomo -t 预检）、Nikki 全量重载或服务重启，并校验核心恢复状态。',
    inputSchema: reloadSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    confirmLabel: '重载或重启代理服务可能导致短暂断流，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof reloadSchema>;
      return reloadClashConfig({ strategy: input.strategy, validateFirst: input.validateFirst });
    },
  },
];
