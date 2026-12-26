import { z } from 'zod';

import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import {
  applyOpenWrtDhcpConfig,
  applyOpenWrtLanConfig,
  applyOpenWrtWanConfig,
  confirmOpenWrtGatewayTransaction,
  createManualOpenWrtSnapshot,
  deleteOpenWrtFirewallRule,
  deleteOpenWrtPortForward,
  deleteOpenWrtStaticLease,
  getOpenWrtGatewayOverview,
  listOpenWrtGatewaySnapshots,
  probeOpenWrtGatewayConnection,
  rebootOpenWrtRouter,
  reconnectOpenWrtWan,
  restoreOpenWrtSnapshot,
  rollbackOpenWrtGatewayTransaction,
  upsertOpenWrtFirewallRule,
  upsertOpenWrtPortForward,
  upsertOpenWrtStaticLease,
} from '@/app/server/netdash-gateway.server';
import {
  dhcpUpdateSchema,
  firewallRuleInputSchema,
  lanUpdateSchema,
  portForwardInputSchema,
  reasonSchema,
  rollbackTimeoutSchema,
  snapshotDomainsSchema,
  staticLeaseInputSchema,
  wanUpdateSchema,
} from '@/app/server/netdash-gateway.validation';
import { getOpenWrtTailscaleStatus } from '@/app/server/netdash-openwrt.server';

import type { AuthContext } from '@/app/server/auth/guard.server';

/**
 * OpenWrt 统一网关配置能力定义（独立文件，复用 netdash 域与 netdash:read / netdash:write 权限）。
 *
 * 所有写能力均采用严格白名单字段校验 + 变更前自动快照 + OpenWrt uci.apply 超时回滚保护；
 * 危险写操作强制要求 confirm="CONFIRM"，严禁执行任意命令或非白名单 UCI 路径。
 */

function gatewayActor(auth: AuthContext): string {
  return auth.tokenName ?? auth.username ?? 'mcp';
}

const gatewayStatusInputSchema = z.object({
  section: z.enum(['all', 'wan', 'lan', 'dhcp', 'leases', 'forwards', 'firewall', 'snapshots']).default('all'),
  wanInterface: z.string().trim().max(32).optional(),
});

const applyWanSchema = z.object({
  config: wanUpdateSchema,
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('修改 OpenWrt WAN 配置可能短暂中断外网，将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const applyLanSchema = z.object({
  config: lanUpdateSchema,
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('修改 OpenWrt LAN 配置可能中断内网管理连接，将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const applyDhcpSchema = z.object({
  config: dhcpUpdateSchema,
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('修改 OpenWrt DHCP 池配置将影响局域网地址分配，将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const manageLeaseSchema = z.object({
  operation: z.enum(['upsert', 'delete']),
  lease: staticLeaseInputSchema.optional(),
  id: z.string().trim().min(1).max(64).optional(),
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('变更 OpenWrt DHCP 静态租约将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const managePortForwardSchema = z.object({
  operation: z.enum(['upsert', 'delete']),
  rule: portForwardInputSchema.optional(),
  id: z.string().trim().min(1).max(64).optional(),
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('变更 OpenWrt 端口转发规则可能暴露内网端口，将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const manageFirewallRuleSchema = z.object({
  operation: z.enum(['upsert', 'delete']),
  rule: firewallRuleInputSchema.optional(),
  id: z.string().trim().min(1).max(64).optional(),
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('变更 OpenWrt 防火墙规则可能影响连通性，将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const rollbackTxSchema = z.object({
  confirm: confirmField('立即回滚当前未确认的 OpenWrt 暂态配置变更，必须传入 CONFIRM'),
});

const createSnapshotSchema = z.object({
  label: z.string().trim().min(1).max(80),
  reason: z.string().trim().max(300).optional(),
});

const restoreSnapshotSchema = z.object({
  snapshotId: z.string().trim().min(1).max(80),
  domains: snapshotDomainsSchema.optional(),
  reason: reasonSchema,
  timeoutSec: rollbackTimeoutSchema.optional(),
  confirm: confirmField('从历史快照恢复 OpenWrt 网关配置将启用超时自动回滚保护，必须传入 CONFIRM'),
});

const wanReconnectSchema = z.object({
  interfaceName: z.string().trim().max(32).optional(),
  mode: z.enum(['reconnect', 'renew']).default('reconnect'),
  reason: reasonSchema,
  confirm: confirmField('触发 OpenWrt WAN 重拨或续约可能短暂中断外网，必须传入 CONFIRM'),
});

const rebootRouterSchema = z.object({
  reason: reasonSchema,
  confirm: confirmField('重启 OpenWrt 路由器将中断全网约 30–90 秒，必须传入 CONFIRM'),
});

export const netdashGatewayCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash',
    verb: 'tailscale_status',
    title: '读取 OpenWrt Tailscale 状态',
    description: '读取 LuCI 中 Tailscale 登录状态、版本、虚拟地址、宣告子网和对等节点数量。登录和授权由用户在 LuCI 完成。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => getOpenWrtTailscaleStatus(),
  },
  {
    domain: 'netdash',
    verb: 'gateway_status',
    title: 'OpenWrt 网关配置状态',
    description: '只读获取 OpenWrt 统一网关配置（WAN、LAN、DHCP、静态租约、端口转发、防火墙规则、安全域、待确认回滚事务与历史快照摘要，已自动脱敏不含密码）。',
    inputSchema: gatewayStatusInputSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { section, wanInterface } = params as z.infer<typeof gatewayStatusInputSchema>;
      const overview = await getOpenWrtGatewayOverview(wanInterface);
      if (section === 'all') return overview;
      const base = {
        routerSource: overview.routerSource,
        supported: overview.supported,
        sampledAt: overview.sampledAt,
        pendingChanges: overview.pendingChanges,
        pendingTransaction: overview.pendingTransaction,
        warnings: overview.warnings,
      };
      switch (section) {
        case 'wan':
          return { ...base, wanInterfaces: overview.wanInterfaces, wan: overview.wan };
        case 'lan':
          return { ...base, lan: overview.lan };
        case 'dhcp':
          return { ...base, dhcp: overview.dhcp };
        case 'leases':
          return { ...base, leases: overview.leases, dynamicLeases: overview.dynamicLeases };
        case 'forwards':
          return { ...base, zones: overview.zones, forwards: overview.forwards };
        case 'firewall':
          return { ...base, zones: overview.zones, firewallRules: overview.firewallRules };
        case 'snapshots':
          return { ...base, snapshots: overview.snapshots };
      }
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_snapshots',
    title: 'OpenWrt 网关配置快照列表',
    description: '列出本地持久化保存的 OpenWrt 网关配置快照摘要（不含密码明文），用于核对与按域恢复。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => ({ snapshots: await listOpenWrtGatewaySnapshots() }),
  },
  {
    domain: 'netdash',
    verb: 'gateway_probe',
    title: '探测 OpenWrt 连通性与回滚状态',
    description: '对 OpenWrt 执行只读短超时连通性探测，并返回当前待确认回滚事务的剩余秒数及是否已自动回滚。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => probeOpenWrtGatewayConnection(),
  },
  {
    domain: 'netdash',
    verb: 'gateway_apply_wan',
    title: '修改 OpenWrt WAN 配置',
    description: '按白名单字段校验更新 OpenWrt WAN 配置（dhcp/pppoe/static），自动保存变更前快照并以超时回滚保护暂态生效；需在超时内调用 netdash_gateway_confirm 正式固化。',
    inputSchema: applyWanSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 WAN 配置会短暂中断外网，并开启自动回滚保护，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof applyWanSchema>;
      return applyOpenWrtWanConfig({
        actor: gatewayActor(auth),
        reason: input.reason,
        timeoutSec: input.timeoutSec,
        config: input.config,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_apply_lan',
    title: '修改 OpenWrt LAN 配置',
    description: '按白名单字段与私网护栏更新 OpenWrt LAN 配置，自动保存变更前快照并以超时回滚保护暂态生效；需在超时内调用 netdash_gateway_confirm 正式固化。',
    inputSchema: applyLanSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 LAN 地址/掩码可能导致管理连接中断，路由器超时未确认将自动回滚，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof applyLanSchema>;
      return applyOpenWrtLanConfig({
        actor: gatewayActor(auth),
        reason: input.reason,
        timeoutSec: input.timeoutSec,
        config: input.config,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_apply_dhcp',
    title: '修改 OpenWrt DHCP 池配置',
    description: '按白名单校验更新 OpenWrt LAN DHCP 池与基础 IPv6/RA 选项，自动生成快照并启用超时回滚保护。',
    inputSchema: applyDhcpSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 DHCP 地址池配置将影响局域网设备获取 IP，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof applyDhcpSchema>;
      return applyOpenWrtDhcpConfig({
        actor: gatewayActor(auth),
        reason: input.reason,
        timeoutSec: input.timeoutSec,
        config: input.config,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_manage_lease',
    title: '管理 OpenWrt DHCP 静态租约',
    description: '新增、编辑（operation="upsert"）或删除（operation="delete"）OpenWrt DHCP 静态租约，自动校验 MAC/IP 冲突并启用快照与超时回滚保护。',
    inputSchema: manageLeaseSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '修改 DHCP 静态租约将重载 dnsmasq 并开启超时回滚保护，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof manageLeaseSchema>;
      if (input.operation === 'delete') {
        if (!input.id) throw new Error('删除静态租约必须提供 id');
        return deleteOpenWrtStaticLease({
          actor: gatewayActor(auth),
          reason: input.reason,
          timeoutSec: input.timeoutSec,
          id: input.id,
        });
      }
      if (!input.lease) throw new Error('新增或编辑静态租约必须提供 lease 对象');
      return upsertOpenWrtStaticLease({
        actor: gatewayActor(auth),
        reason: input.reason,
        timeoutSec: input.timeoutSec,
        lease: input.lease,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_manage_port_forward',
    title: '管理 OpenWrt 端口转发',
    description: '新增、编辑（operation="upsert"）或删除（operation="delete"）OpenWrt 端口转发规则（firewall.@redirect），严格限制白名单字段与真实安全域并启用超时回滚保护。',
    inputSchema: managePortForwardSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '变更端口转发规则会改变外网入站映射，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof managePortForwardSchema>;
      if (input.operation === 'delete') {
        if (!input.id) throw new Error('删除端口转发必须提供 id');
        return deleteOpenWrtPortForward({
          actor: gatewayActor(auth),
          reason: input.reason,
          timeoutSec: input.timeoutSec,
          id: input.id,
        });
      }
      if (!input.rule) throw new Error('新增或编辑端口转发必须提供 rule 对象');
      return upsertOpenWrtPortForward({
        actor: gatewayActor(auth),
        reason: input.reason,
        timeoutSec: input.timeoutSec,
        rule: input.rule,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_manage_firewall_rule',
    title: '管理 OpenWrt 防火墙规则',
    description: '新增、编辑（operation="upsert"）或删除（operation="delete"）OpenWrt 防火墙访问规则（firewall.@rule），按白名单字段与防锁死护栏校验并启用超时回滚保护。',
    inputSchema: manageFirewallRuleSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '变更防火墙访问规则可能影响网络连通性，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof manageFirewallRuleSchema>;
      if (input.operation === 'delete') {
        if (!input.id) throw new Error('删除防火墙规则必须提供 id');
        return deleteOpenWrtFirewallRule({
          actor: gatewayActor(auth),
          reason: input.reason,
          timeoutSec: input.timeoutSec,
          id: input.id,
        });
      }
      if (!input.rule) throw new Error('新增或编辑防火墙规则必须提供 rule 对象');
      return upsertOpenWrtFirewallRule({
        actor: gatewayActor(auth),
        reason: input.reason,
        timeoutSec: input.timeoutSec,
        rule: input.rule,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_confirm',
    title: '确认 OpenWrt 暂态配置提交',
    description: '调用 OpenWrt uci.confirm 固化当前待确认的暂态配置变更，取消超时自动回滚定时器。',
    inputSchema: z.object({}),
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    handler: async ({ auth }) => confirmOpenWrtGatewayTransaction(gatewayActor(auth)),
  },
  {
    domain: 'netdash',
    verb: 'gateway_rollback',
    title: '立即回滚 OpenWrt 暂态配置',
    description: '调用 OpenWrt uci.rollback 立即回滚当前未确认的暂态配置变更，恢复变更前状态。',
    inputSchema: rollbackTxSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '立即回滚当前未确认配置并重载服务，必须显式确认',
    handler: async ({ auth }) => rollbackOpenWrtGatewayTransaction(gatewayActor(auth)),
  },
  {
    domain: 'netdash',
    verb: 'gateway_create_snapshot',
    title: '创建 OpenWrt 配置快照',
    description: '手动捕获当前 OpenWrt 网关的脱敏配置快照并持久化保存到本地数据库。',
    inputSchema: createSnapshotSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof createSnapshotSchema>;
      return {
        snapshot: await createManualOpenWrtSnapshot({
          actor: gatewayActor(auth),
          label: input.label,
          reason: input.reason,
        }),
      };
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_restore_snapshot',
    title: '从快照恢复 OpenWrt 网关配置',
    description: '按指定快照 ID 与配置域恢复 OpenWrt 网关配置（不含密码字段），自动备份当前配置并启用超时回滚保护。',
    inputSchema: restoreSnapshotSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '从历史快照恢复网关配置会覆盖所选域的路由器配置，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof restoreSnapshotSchema>;
      return restoreOpenWrtSnapshot({
        actor: gatewayActor(auth),
        snapshotId: input.snapshotId,
        domains: input.domains,
        reason: input.reason,
        timeoutSec: input.timeoutSec,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_wan_reconnect',
    title: '触发 OpenWrt WAN 重拨或续约',
    description: '对指定白名单 WAN 接口触发受限重拨（up）或 DHCP 续约（renew），先写入持久化操作日志再执行。',
    inputSchema: wanReconnectSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '触发 OpenWrt WAN 重拨会短暂中断外网连接，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof wanReconnectSchema>;
      return reconnectOpenWrtWan({
        actor: gatewayActor(auth),
        interfaceName: input.interfaceName,
        mode: input.mode,
        reason: input.reason,
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'gateway_reboot',
    title: '安全重启 OpenWrt 路由器',
    description: '调用 OpenWrt system.reboot 安全重启路由器（若存在未确认回滚事务则拒绝执行；先记录持久化审计日志再下发）。',
    inputSchema: rebootRouterSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    confirmLabel: '重启 OpenWrt 路由器将导致全网中断 30–90 秒，必须显式确认',
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof rebootRouterSchema>;
      return rebootOpenWrtRouter({
        actor: gatewayActor(auth),
        reason: input.reason,
      });
    },
  },
];
