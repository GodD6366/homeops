import { z } from 'zod';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { CapabilityError } from '@/app/server/capabilities/registry';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import {
  addAdGuardClient,
  addAdGuardFilter,
  ADGUARD_FILTER_INTERVALS,
  ADGUARD_QUERYLOG_STATUSES,
  ADGUARD_UPSTREAM_MODES,
  adGuardClientPayloadSchema,
  adGuardDnsConfigInputSchema,
  adGuardTestUpstreamsInputSchema,
  adGuardUserRulesInputSchema,
  appendAdGuardUserRule,
  checkAdGuardHost,
  clearAdGuardCache,
  deleteAdGuardClient,
  getAdGuardSettingsSnapshot,
  isValidFilterUrl,
  queryAdGuardLog,
  refreshAdGuardFilters,
  removeAdGuardFilter,
  setAdGuardProtection,
  setAdGuardUserRules,
  testAdGuardUpstreams,
  updateAdGuardClient,
  updateAdGuardDnsConfig,
  updateAdGuardFilteringConfig,
  updateAdGuardFilter,
} from '@/app/server/netdash-adguard-admin.server';
import {
  checkChinaDnsDomain,
  chinaDnsConfigureInputSchema,
  configureChinaDns,
  manageChinaDnsDomain,
  readChinaDnsOverview,
  restartChinaDns,
} from '@/app/server/netdash-chinadns.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';

const adguardQueryLogSchema = z.object({
  search: z.string().trim().max(256).default('').describe('按域名或客户端关键词过滤'),
  responseStatus: z.enum(ADGUARD_QUERYLOG_STATUSES).default('all').describe('按过滤/响应状态筛选'),
  limit: z.number().int().min(1).max(200).default(50).describe('返回条数（1–200，默认 50）'),
  olderThan: z.string().trim().max(64).optional().describe('分页游标，传上一页 oldest 字段'),
});

const adguardCheckHostSchema = z.object({
  domain: z.string().trim().min(1).max(253).describe('待检查的域名或网址'),
});

const adguardSetProtectionSchema = z.object({
  enabled: z.boolean().describe('true 开启全局 DNS 保护，false 暂停保护'),
  durationMinutes: z.number().int().min(1).max(1440).optional()
    .describe('仅 enabled=false 时有效：临时暂停分钟数；不传表示永久暂停'),
  confirm: confirmField('切换全网 AdGuard Home DNS 拦截保护状态必须显式确认，值为 CONFIRM'),
});

const adguardUpdateDnsSchema = z.object({
  upstreamDns: adGuardDnsConfigInputSchema.shape.upstreamDns.describe('上游 DNS 列表（至少 1 条有效记录）'),
  upstreamMode: z.enum(ADGUARD_UPSTREAM_MODES).describe('上游查询模式：load_balance / parallel / fastest_addr'),
  bootstrapDns: adGuardDnsConfigInputSchema.shape.bootstrapDns.describe('Bootstrap DNS（纯 IP 或 IP:端口）'),
  fallbackDns: adGuardDnsConfigInputSchema.shape.fallbackDns.describe('后备 DNS 列表'),
  upstreamTimeout: adGuardDnsConfigInputSchema.shape.upstreamTimeout.describe('上游超时（1–60 秒）'),
  cacheEnabled: z.boolean().describe('是否启用 DNS 缓存'),
  cacheSize: adGuardDnsConfigInputSchema.shape.cacheSize.describe('缓存容量（字节）'),
  cacheTtlMin: adGuardDnsConfigInputSchema.shape.cacheTtlMin.describe('最小缓存 TTL（秒）'),
  cacheTtlMax: adGuardDnsConfigInputSchema.shape.cacheTtlMax.describe('最大缓存 TTL（秒）'),
  cacheOptimistic: z.boolean().describe('是否启用乐观缓存'),
  dnssecEnabled: z.boolean().describe('是否启用 DNSSEC'),
  confirm: confirmField('修改 AdGuard Home 上游与缓存配置可能影响全网解析，必须显式确认，值为 CONFIRM'),
});

const adguardClearCacheSchema = z.object({
  confirm: confirmField('清空 AdGuard Home DNS 缓存必须显式确认，值为 CONFIRM'),
});

const adguardManageFilterSchema = z.object({
  operation: z.enum(['config', 'add', 'update', 'remove', 'refresh'])
    .describe('操作类型：config（全局开关与周期）/ add / update / remove / refresh'),
  whitelist: z.boolean().default(false).describe('是否针对白名单订阅列表（默认 false 为拦截列表）'),
  enabled: z.boolean().optional().describe('operation=config 或 update 时生效：启停状态'),
  interval: z.number().int().refine(
    (value) => (ADGUARD_FILTER_INTERVALS as readonly number[]).includes(value),
    '更新间隔仅支持 0、1、12、24、72 或 168 小时',
  ).optional().describe('operation=config 时生效：自动更新周期（小时）'),
  name: z.string().trim().min(1).max(120).optional().describe('operation=add 或 update 时的订阅名称'),
  url: z.string().trim().min(1).max(1024).refine(isValidFilterUrl, '仅支持 http(s):// 链接').optional()
    .describe('订阅地址（add / update / remove）'),
  targetUrl: z.string().trim().min(1).max(1024).optional()
    .describe('operation=update 时的原订阅地址（未改地址时可省略，默认取 url）'),
  confirm: confirmField('变更或刷新 AdGuard Home 过滤订阅必须显式确认，值为 CONFIRM'),
});

const adguardSetRulesSchema = z.object({
  mode: z.enum(['replace', 'append']).default('replace')
    .describe('replace 覆盖全部自定义规则，append 追加单条规则（去重）'),
  rules: adGuardUserRulesInputSchema.shape.rules.optional()
    .describe('mode=replace 时的完整自定义规则数组'),
  rule: z.string().trim().min(1).max(512).optional()
    .describe('mode=append 时追加的单条规则，例如 ||example.com^ 或 @@||example.com^'),
  confirm: confirmField('修改 AdGuard Home 自定义过滤规则必须显式确认，值为 CONFIRM'),
});

const adguardManageClientSchema = z.object({
  operation: z.enum(['add', 'update', 'delete']).describe('操作类型：add / update / delete'),
  originalName: z.string().trim().min(1).max(80).optional()
    .describe('operation=update 时为原客户端名称；operation=delete 时为待删除客户端名称'),
  client: adGuardClientPayloadSchema.optional()
    .describe('operation=add 或 update 时的客户端完整配置'),
  confirm: confirmField('变更 AdGuard Home 客户端配置必须显式确认，值为 CONFIRM'),
});

const chinaDnsCheckDomainSchema = z.object({
  domain: z.string().trim().min(1).max(512).describe('要检测的域名或 HTTP(S) 网址'),
});

const chinaDnsConfigureSchema = z.object({
  chinaDns: chinaDnsConfigureInputSchema.shape.chinaDns.describe('国内 DNS 上游列表（1–4 个 IPv4 或 IPv4#端口）'),
  trustDns: chinaDnsConfigureInputSchema.shape.trustDns.describe('代理域名上游列表（1–4 个 IPv4 或 IPv4#端口）'),
  timeoutSec: chinaDnsConfigureInputSchema.shape.timeoutSec.describe('超时秒数（1–10）'),
  cache: chinaDnsConfigureInputSchema.shape.cache.describe('缓存容量（0–65536，0 表示关闭）'),
  cacheStale: chinaDnsConfigureInputSchema.shape.cacheStale.describe('缓存过期保留秒数（0–604800）'),
  confirm: confirmField('保存 ChinaDNS-NG 配置并重启服务将短暂中断 DNS 解析，必须显式确认，值为 CONFIRM'),
});

const chinaDnsManageDomainSchema = z.object({
  operation: z.enum(['add', 'remove']).describe('add 加入托管分流域名，remove 从托管分流域名移除'),
  domain: z.string().trim().min(1).max(512).describe('目标公网域名（不含内网与受保护系统域）'),
  confirm: confirmField('修改 ChinaDNS-NG 托管分流域名将重启分流服务，必须显式确认，值为 CONFIRM'),
});

const chinaDnsRestartSchema = z.object({
  confirm: confirmField('重启 OpenWrt ChinaDNS-NG 将短暂中断 DNS 解析（通常 1–2 秒），必须显式确认，值为 CONFIRM'),
});

/**
 * NetDash DNS（AdGuard Home + ChinaDNS-NG）统一管理能力集。
 * 复用 domain='netdash'、feature='netdash' 及 netdash:read / netdash:write 细分权限。
 */
export const netdashDnsCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash',
    verb: 'adguard_settings',
    title: 'AdGuard Home 完整配置快照',
    description: '读取 AdGuard Home 运行状态、保护开关、上游 DNS 与缓存配置、过滤订阅列表、自定义规则及客户端列表。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      return getAdGuardSettingsSnapshot();
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_querylog',
    title: 'AdGuard Home 查询日志检索',
    description: '按关键字、过滤状态与游标分页检索 AdGuard Home 实时 DNS 查询日志。',
    inputSchema: adguardQueryLogSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adguardQueryLogSchema>;
      return queryAdGuardLog(input);
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_check_host',
    title: 'AdGuard Home 域名规则检测',
    description: '测试单个域名在 AdGuard Home 当前过滤订阅与自定义规则下的命中情况（只读）。',
    inputSchema: adguardCheckHostSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const { domain } = params as z.infer<typeof adguardCheckHostSchema>;
      return checkAdGuardHost(domain);
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_test_upstreams',
    title: 'AdGuard Home 测试上游连通性',
    description: '向 AdGuard Home 发起上游 DNS 连通性探测，验证候选上游、Bootstrap 与后备地址是否可达（不保存）。',
    inputSchema: adGuardTestUpstreamsInputSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adGuardTestUpstreamsInputSchema>;
      return testAdGuardUpstreams(input);
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_set_protection',
    title: '切换 AdGuard Home 保护开关',
    description: '开启、定时暂停或永久暂停 AdGuard Home 全局 DNS 拦截保护，写后自动回读核验。',
    inputSchema: adguardSetProtectionSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '切换 AdGuard Home 全网 DNS 保护状态影响全部局域网设备，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adguardSetProtectionSchema>;
      return setAdGuardProtection({
        enabled: input.enabled,
        durationMs: input.enabled || input.durationMinutes === undefined
          ? undefined
          : input.durationMinutes * 60_000,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_update_dns',
    title: '更新 AdGuard Home 上游与缓存配置',
    description: '保存 AdGuard Home 上游 DNS、负载均衡模式、Bootstrap/后备 DNS、超时、缓存及 DNSSEC 配置；写后回读校验失败时自动回滚。',
    inputSchema: adguardUpdateDnsSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 AdGuard Home 上游 DNS 与缓存配置可能影响全网域名解析，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adguardUpdateDnsSchema>;
      if (input.cacheTtlMax !== 0 && input.cacheTtlMin > input.cacheTtlMax) {
        throw new CapabilityError(400, '最小缓存 TTL 不能大于最大缓存 TTL');
      }
      return updateAdGuardDnsConfig({
        upstreamDns: input.upstreamDns,
        upstreamMode: input.upstreamMode,
        bootstrapDns: input.bootstrapDns,
        fallbackDns: input.fallbackDns,
        upstreamTimeout: input.upstreamTimeout,
        cacheEnabled: input.cacheEnabled,
        cacheSize: input.cacheSize,
        cacheTtlMin: input.cacheTtlMin,
        cacheTtlMax: input.cacheTtlMax,
        cacheOptimistic: input.cacheOptimistic,
        dnssecEnabled: input.dnssecEnabled,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_clear_cache',
    title: '清空 AdGuard Home DNS 缓存',
    description: '立即清空 AdGuard Home 内存中的 DNS 解析缓存。',
    inputSchema: adguardClearCacheSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    confirmLabel: '清空 AdGuard Home DNS 缓存将使后续请求重新查询上游，必须显式确认',
    handler: async () => {
      await applyAppConfigEnvOverrides();
      return clearAdGuardCache();
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_manage_filter',
    title: '管理 AdGuard Home 过滤订阅',
    description: '管理 AdGuard Home 过滤总开关/更新周期，或新增、更新/启停、删除、刷新黑名单/白名单订阅列表。',
    inputSchema: adguardManageFilterSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 AdGuard Home 过滤订阅会影响全网域名拦截范围，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adguardManageFilterSchema>;
      switch (input.operation) {
        case 'config':
          if (typeof input.enabled !== 'boolean' || typeof input.interval !== 'number') {
            throw new CapabilityError(400, 'operation=config 时必须提供 enabled 与 interval');
          }
          return updateAdGuardFilteringConfig({ enabled: input.enabled, interval: input.interval });
        case 'add':
          if (!input.name || !input.url) {
            throw new CapabilityError(400, 'operation=add 时必须提供 name 与 url');
          }
          return addAdGuardFilter({ name: input.name, url: input.url, whitelist: input.whitelist });
        case 'update':
          if (!input.name || !input.url || typeof input.enabled !== 'boolean') {
            throw new CapabilityError(400, 'operation=update 时必须提供 name、url 与 enabled');
          }
          return updateAdGuardFilter({
            targetUrl: input.targetUrl ?? input.url,
            whitelist: input.whitelist,
            name: input.name,
            url: input.url,
            enabled: input.enabled,
          });
        case 'remove':
          if (!input.url) {
            throw new CapabilityError(400, 'operation=remove 时必须提供 url');
          }
          return removeAdGuardFilter({ url: input.url, whitelist: input.whitelist });
        case 'refresh':
          return refreshAdGuardFilters(input.whitelist);
      }
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_set_rules',
    title: '更新 AdGuard Home 自定义规则',
    description: '全量替换或去重追加 AdGuard Home 自定义过滤规则；写后核验失败自动尝试恢复原规则。',
    inputSchema: adguardSetRulesSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 AdGuard Home 自定义过滤规则将立即影响全网解析，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adguardSetRulesSchema>;
      if (input.mode === 'append') {
        if (!input.rule) throw new CapabilityError(400, 'mode=append 时必须提供 rule');
        return appendAdGuardUserRule(input.rule);
      }
      if (!input.rules) throw new CapabilityError(400, 'mode=replace 时必须提供 rules 数组');
      return setAdGuardUserRules({ rules: input.rules });
    },
  },
  {
    domain: 'netdash',
    verb: 'adguard_manage_client',
    title: '管理 AdGuard Home 客户端',
    description: '新增、更新或删除 AdGuard Home 持久化客户端规则与独立上游配置。',
    inputSchema: adguardManageClientSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改或删除 AdGuard Home 客户端配置将改变对应设备的 DNS 策略，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof adguardManageClientSchema>;
      if (input.operation === 'add') {
        if (!input.client) throw new CapabilityError(400, 'operation=add 时必须提供 client');
        return addAdGuardClient(input.client);
      }
      if (input.operation === 'update') {
        if (!input.originalName || !input.client) {
          throw new CapabilityError(400, 'operation=update 时必须提供 originalName 与 client');
        }
        return updateAdGuardClient(input.originalName, input.client);
      }
      const targetName = input.originalName ?? input.client?.name;
      if (!targetName) throw new CapabilityError(400, 'operation=delete 时必须提供 originalName');
      return deleteAdGuardClient(targetName);
    },
  },
  {
    domain: 'netdash',
    verb: 'chinadns_status',
    title: 'ChinaDNS-NG 状态与托管分流域名',
    description: '读取 OpenWrt 上 ChinaDNS-NG 运行状态、上游/缓存配置、GFW 列表统计及 HomeOps 托管分流域名列表。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => executeOpenWrtUbus((call) => readChinaDnsOverview(call)),
  },
  {
    domain: 'netdash',
    verb: 'chinadns_check_domain',
    title: 'ChinaDNS-NG 域名分流命中检查',
    description: '实时检查指定域名在 OpenWrt ChinaDNS-NG 中的 gfwlist 分流命中状态与托管情况（只读）。',
    inputSchema: chinaDnsCheckDomainSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { domain } = params as z.infer<typeof chinaDnsCheckDomainSchema>;
      return executeOpenWrtUbus((call) => checkChinaDnsDomain(call, domain));
    },
  },
  {
    domain: 'netdash',
    verb: 'chinadns_configure',
    title: '配置 ChinaDNS-NG 上游与缓存',
    description: '更新 OpenWrt ChinaDNS-NG 的国内 DNS、代理域名上游、超时与缓存参数并重启生效；重启失败时路由器自动回滚。',
    inputSchema: chinaDnsConfigureSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '保存 ChinaDNS-NG 配置并重启服务会短暂中断域名解析，必须显式确认',
    handler: async ({ params }) => {
      const input = params as z.infer<typeof chinaDnsConfigureSchema>;
      return executeOpenWrtUbus((call) => configureChinaDns(call, {
        chinaDns: input.chinaDns,
        trustDns: input.trustDns,
        timeoutSec: input.timeoutSec,
        cache: input.cache,
        cacheStale: input.cacheStale,
      }));
    },
  },
  {
    domain: 'netdash',
    verb: 'chinadns_manage_domain',
    title: '管理 ChinaDNS-NG 分流域名',
    description: '向 OpenWrt ChinaDNS-NG 的 gfwlist 托管列表新增或移除完整公网域名，经原子写入重启并支持失败自动回滚。',
    inputSchema: chinaDnsManageDomainSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 ChinaDNS-NG 托管分流域名会改变该域名及子域的 DNS 出口并重启服务，必须显式确认',
    handler: async ({ params }) => {
      const { domain, operation } = params as z.infer<typeof chinaDnsManageDomainSchema>;
      return executeOpenWrtUbus((call) => manageChinaDnsDomain(call, domain, operation));
    },
  },
  {
    domain: 'netdash',
    verb: 'chinadns_restart',
    title: '重启 ChinaDNS-NG 服务',
    description: '重启 OpenWrt 上的 ChinaDNS-NG 服务并回读进程与监听状态。',
    inputSchema: chinaDnsRestartSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '重启 ChinaDNS-NG 将造成约 1–2 秒 DNS 解析中断，必须显式确认',
    handler: async () => executeOpenWrtUbus((call) => restartChinaDns(call)),
  },
];
