// 私人户型仅供 OWNER 网页使用，不作为 NetDash 工具或快照字段提供。
import { z } from 'zod';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import { getNetDashSources, getNetDashDashboardResult } from '@/app/server/netdash-dashboard.server';
import { detectNetDashAnomalies } from '@/app/server/netdash-anomaly.server';
import { getRecentAnomalyEvents } from '@/app/server/netdash-anomaly-history.server';
import { getFirewall } from '@/app/server/netdash-firewall.server';
import { getFlowSummary } from '@/app/server/netdash-flows.server';
import { getNetDashConfig } from '@/app/server/netdash-config.server';
import { summarizeRecentDevices } from '@/app/server/netdash-device.server';
import { getNetDashTrends } from '@/app/server/netdash-metrics.server';
import {
  getNetDashRecoveryStatus,
  recordNetDashOperation,
  triggerManualOpenWrtWanRedial,
  updateNetDashOperation,
  type NetDashOperationStatus,
  type NetDashOperationType,
} from '@/app/server/netdash-recovery.server';
import type { AuthContext } from '@/app/server/auth/guard.server';

const NETDASH_OPERATION_TYPES: readonly [NetDashOperationType, ...NetDashOperationType[]] = [
  'router-wan-redial', 'router-reboot', 'service-restart', 'configuration-change', 'diagnostic',
];

const NETDASH_OPERATION_STATUSES: readonly [NetDashOperationStatus, ...NetDashOperationStatus[]] = [
  'pending', 'scheduled', 'succeeded', 'failed', 'cancelled',
];

function netdashActor(auth: AuthContext): string {
  return auth.tokenName ?? auth.username ?? 'mcp';
}

const hoursSchema = z.number().int().min(1).max(168).default(24);
const operationRecordSchema = z.object({
  operation: z.enum(NETDASH_OPERATION_TYPES),
  reason: z.string().trim().min(1).max(4_000),
  status: z.enum(NETDASH_OPERATION_STATUSES).default('pending'),
  evidence: z.array(z.string().trim().min(1)).max(50).default([]),
  wanIpBefore: z.string().trim().max(64).optional(),
  outcome: z.string().trim().max(2_000).optional(),
  error: z.string().trim().max(2_000).optional(),
});
const operationCompleteSchema = z.object({
  id: z.string().trim().min(1).max(160),
  status: z.enum(NETDASH_OPERATION_STATUSES).default('succeeded'),
  scheduleId: z.number().int().positive().optional(),
  evidence: z.array(z.string().trim().min(1)).max(50).default([]),
  wanIpAfter: z.string().trim().max(64).optional(),
  outcome: z.string().trim().max(2_000).optional(),
  error: z.string().trim().max(2_000).optional(),
});
const wanRedialSchema = z.object({
  reason: z.string().trim().min(1).max(4_000),
  evidence: z.array(z.string().trim().min(1)).max(50).default([]),
  confirm: confirmField('向 OpenWrt 触发真实 WAN 接口重拨必须显式确认，值为 CONFIRM'),
});

export const netdashCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash',
    verb: 'dashboard',
    title: 'NetDash 聚合看板',
    description: '读取 OpenWrt 主路由、Nikki、ChinaDNS-NG、AdGuard、服务探测、设备与异常。包含 WAN 实时速率、近期流量及全网连接数与上限。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      return getNetDashDashboardResult();
    },
  },
  {
    domain: 'netdash',
    verb: 'firewall_summary',
    title: '防火墙配置统计',
    description: '读取 OpenWrt 安全域、转发、访问规则和端口映射数量，不返回地址或规则明细。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      const { zones, rules, sampledAt } = await getFirewall();
      return {
        sampledAt, zones: zones.length,
        forwardings: rules.filter(rule => rule.type === 'forwarding').length,
        accessRules: rules.filter(rule => rule.type === 'rule').length,
        redirects: rules.filter(rule => rule.type === 'redirect').length,
        enabled: rules.filter(rule => rule.enabled).length,
      };
    },
  },
  {
    domain: 'netdash',
    verb: 'route_summary',
    title: '实时链路统计',
    description: '读取 OpenWrt 当前代理连接、设备、分组及近期 DNS 查询数量，不包含域名、设备地址或节点明细。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: getFlowSummary,
  },
  {
    domain: 'netdash',
    verb: 'adguard',
    title: 'AdGuard 数据源快照',
    description: '返回 AdGuard 防护状态与统计快照。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      return (await getNetDashSources()).adguard;
    },
  },
  {
    domain: 'netdash',
    verb: 'trends',
    title: 'NetDash 时序趋势',
    description: '返回最近 N 小时（1–168，默认 24）的分钟级时序趋势。',
    inputSchema: z.object({ hours: hoursSchema }),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const { hours } = params as z.infer<z.ZodObject<{ hours: typeof hoursSchema }>>;
      const rangeMs = hours * 60 * 60_000;
      const data = await getNetDashTrends(rangeMs);
      return { rangeMs, data };
    },
  },
  {
    domain: 'netdash',
    verb: 'devices',
    title: 'NetDash 最近设备',
    description: '汇总主路由与 Nikki 中最近新接入或在线的局域网设备。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      const sources = await getNetDashSources();
      return { devices: summarizeRecentDevices(sources.nikki.data, sources.xiaomi.data, 8) };
    },
  },
  {
    domain: 'netdash',
    verb: 'anomalies',
    title: 'NetDash 异常检测',
    description: '返回当前检测到的异常与最近异常历史（只读，不触发通知副作用）。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      const [sources, config, history] = await Promise.all([
        getNetDashSources(),
        getNetDashConfig(),
        getRecentAnomalyEvents(30),
      ]);
      const current = detectNetDashAnomalies(sources, config.ruleSeverities).filter(
        (anomaly) => config.enabledRules[anomaly.ruleId],
      );
      return { current, history };
    },
  },
  {
    domain: 'netdash',
    verb: 'recovery_status',
    title: 'NetDash 网络自愈状态',
    description: '返回网络自愈配置（脱敏）与运行状态（动作日志、事故状态）。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => {
      await applyAppConfigEnvOverrides();
      return getNetDashRecoveryStatus();
    },
  },
  {
    domain: 'netdash',
    verb: 'operation_list',
    title: '列出网络操作日志',
    description: '按时间倒序列出网络操作日志（诊断/重拨/重启/配置变更）。',
    inputSchema: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const { limit } = params as { limit: number };
      const status = await getNetDashRecoveryStatus();
      return [...status.state.actions].sort((left, right) => right.createdAt - left.createdAt).slice(0, limit);
    },
  },
  {
    domain: 'netdash',
    verb: 'operation_record',
    title: '记录网络操作日志',
    description: '记录一条人工网络操作日志（诊断/配置变更/服务重启），不执行外部动作。',
    inputSchema: operationRecordSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof operationRecordSchema>;
      return recordNetDashOperation({
        operation: input.operation,
        actor: netdashActor(auth),
        reason: input.reason,
        status: input.status,
        evidence: input.evidence,
        wanIpBefore: input.wanIpBefore,
        outcome: input.outcome,
        error: input.error,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'operation_complete',
    title: '更新网络操作日志',
    description: '标记操作完成并回填计划 ID、WAN IP 前后变化、结果与证据（追加去重）。',
    inputSchema: operationCompleteSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: async ({ params }) => {
      const input = params as z.infer<typeof operationCompleteSchema>;
      return updateNetDashOperation(input.id, {
        status: input.status,
        completedAt: Date.now(),
        scheduleId: input.scheduleId,
        evidence: input.evidence,
        wanIpAfter: input.wanIpAfter,
        outcome: input.outcome,
        error: input.error,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'wan_redial',
    title: '触发 OpenWrt WAN 重拨',
    description: '向 OpenWrt 触发真实 WAN 接口重拨（先落审计日志再执行）。',
    inputSchema: wanRedialSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    confirmLabel: '触发 OpenWrt WAN 重拨会短暂中断外网，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof wanRedialSchema>;
      return triggerManualOpenWrtWanRedial({
        actor: netdashActor(auth),
        reason: input.reason,
        evidence: input.evidence,
      });
    },
  },
];
