import { NextRequest } from 'next/server';
import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { CONFIRM_LITERAL } from '@/app/server/capabilities/types';
import {
  applyOpenWrtDhcpConfig,
  applyOpenWrtLanConfig,
  applyOpenWrtWanConfig,
  confirmOpenWrtGatewayTransaction,
  createManualOpenWrtSnapshot,
  deleteOpenWrtFirewallRule,
  deleteOpenWrtPortForward,
  deleteOpenWrtSnapshot,
  deleteOpenWrtStaticLease,
  GatewayError,
  getOpenWrtGatewayOverview,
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
  isValidUciIdentifier,
  lanUpdateSchema,
  portForwardInputSchema,
  reasonSchema,
  rollbackTimeoutSchema,
  snapshotDomainsSchema,
  staticLeaseInputSchema,
  wanUpdateSchema,
} from '@/app/server/netdash-gateway.validation';
import { getOpenWrtTailscaleStatus } from '@/app/server/netdash-openwrt.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };
const confirmSchema = z.literal(CONFIRM_LITERAL, { error: '危险写操作必须携带显式确认 confirm="CONFIRM"' });

const gatewayPostSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('update-wan'),
    config: wanUpdateSchema,
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('update-lan'),
    config: lanUpdateSchema,
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('update-dhcp'),
    config: dhcpUpdateSchema,
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('upsert-lease'),
    lease: staticLeaseInputSchema,
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('delete-lease'),
    id: z.string().trim().min(1).max(64),
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('upsert-forward'),
    rule: portForwardInputSchema,
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('delete-forward'),
    id: z.string().trim().min(1).max(64),
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('upsert-firewall-rule'),
    rule: firewallRuleInputSchema,
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('delete-firewall-rule'),
    id: z.string().trim().min(1).max(64),
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('confirm-tx'),
  }),
  z.strictObject({
    action: z.literal('rollback-tx'),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('create-snapshot'),
    label: z.string().trim().min(1, '请填写快照名称').max(80),
    reason: z.string().trim().max(300).optional(),
  }),
  z.strictObject({
    action: z.literal('delete-snapshot'),
    snapshotId: z.string().trim().min(1).max(80),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('restore-snapshot'),
    snapshotId: z.string().trim().min(1).max(80),
    domains: snapshotDomainsSchema.optional(),
    reason: reasonSchema,
    timeoutSec: rollbackTimeoutSchema.optional(),
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('wan-reconnect'),
    interfaceName: z.string().trim().max(32).optional(),
    mode: z.enum(['reconnect', 'renew']).optional(),
    reason: reasonSchema,
    confirm: confirmSchema,
  }),
  z.strictObject({
    action: z.literal('reboot'),
    reason: reasonSchema,
    confirm: confirmSchema,
  }),
]);

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function actorOf(ctx: { tokenName?: string | null; username?: string | null; principal: string }): string {
  return ctx.tokenName ?? ctx.username ?? ctx.principal;
}

function formatError(error: unknown, fallback: string): Response {
  if (error instanceof GatewayError) {
    return ERROR({ message: error.message, code: error.code }, { status: error.status, headers: HEADERS });
  }
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    const message = first ? first.message : '参数校验失败';
    return ERROR({ message, issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) }, { status: 400, headers: HEADERS });
  }
  console.error('OpenWrt 网关配置接口异常:', error instanceof Error ? error.message : '未知错误');
  return ERROR({ message: fallback }, { status: 500, headers: HEADERS });
}

/**
 * OpenWrt 统一网关配置查询与连通性探针接口。
 * @swagger
 * /api/netdash/gateway:
 *   get:
 *     parameters:
 *       - { in: query, name: view, schema: { type: string, enum: [tailscale] }, description: 仅获取 Tailscale 状态 }
 *     summary: 读取 OpenWrt WAN/LAN/DHCP/静态租约/端口转发/防火墙规则与配置快照
 *     tags: [NetDash]
 */
export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可查看网关配置' }, { status: 403, headers: HEADERS });
  }

  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get('view') === 'tailscale') {
      return SUCCESS(await getOpenWrtTailscaleStatus(), { headers: HEADERS });
    }
    if (searchParams.get('probe') === '1') {
      const probe = await probeOpenWrtGatewayConnection();
      return SUCCESS(probe, { headers: HEADERS });
    }
    const wan = searchParams.get('wan')?.trim() || undefined;
    if (wan && !isValidUciIdentifier(wan)) {
      return ERROR({ message: 'WAN 接口参数格式无效' }, { status: 400, headers: HEADERS });
    }
    const overview = await getOpenWrtGatewayOverview(wan);
    return SUCCESS(overview, { headers: HEADERS });
  } catch (error) {
    return formatError(error, '读取 OpenWrt 网关配置失败');
  }
};

/**
 * OpenWrt 统一网关配置受控写入、回滚确认、快照恢复、重拨与重启接口。
 * @swagger
 * /api/netdash/gateway:
 *   post:
 *     summary: 执行 OpenWrt 网关受限配置写入、事务确认/回滚、快照恢复、WAN 重拨与重启
 *     tags: [NetDash]
 */
export const POST = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session') {
    if (!guard.ctx.isOwner) {
      return ERROR({ message: '仅管理员可修改网关配置' }, { status: 403, headers: HEADERS });
    }
    if (!isSameOrigin(request)) {
      return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
    }
  }
  if (!request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 application/json' }, { status: 415, headers: HEADERS });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return ERROR({ message: '请求体不是有效 JSON' }, { status: 400, headers: HEADERS });
  }

  const parsed = gatewayPostSchema.safeParse(rawBody);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return ERROR(
      {
        message: first?.message || '请求参数无效',
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      },
      { status: 400, headers: HEADERS },
    );
  }

  const actor = actorOf(guard.ctx);
  const body = parsed.data;

  try {
    switch (body.action) {
      case 'update-wan':
        return SUCCESS(await applyOpenWrtWanConfig({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          config: body.config,
        }), { headers: HEADERS });
      case 'update-lan':
        return SUCCESS(await applyOpenWrtLanConfig({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          config: body.config,
        }), { headers: HEADERS });
      case 'update-dhcp':
        return SUCCESS(await applyOpenWrtDhcpConfig({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          config: body.config,
        }), { headers: HEADERS });
      case 'upsert-lease':
        return SUCCESS(await upsertOpenWrtStaticLease({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          lease: body.lease,
        }), { headers: HEADERS });
      case 'delete-lease':
        return SUCCESS(await deleteOpenWrtStaticLease({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          id: body.id,
        }), { headers: HEADERS });
      case 'upsert-forward':
        return SUCCESS(await upsertOpenWrtPortForward({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          rule: body.rule,
        }), { headers: HEADERS });
      case 'delete-forward':
        return SUCCESS(await deleteOpenWrtPortForward({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          id: body.id,
        }), { headers: HEADERS });
      case 'upsert-firewall-rule':
        return SUCCESS(await upsertOpenWrtFirewallRule({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          rule: body.rule,
        }), { headers: HEADERS });
      case 'delete-firewall-rule':
        return SUCCESS(await deleteOpenWrtFirewallRule({
          actor,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
          id: body.id,
        }), { headers: HEADERS });
      case 'confirm-tx':
        return SUCCESS(await confirmOpenWrtGatewayTransaction(actor), { headers: HEADERS });
      case 'rollback-tx':
        return SUCCESS(await rollbackOpenWrtGatewayTransaction(actor), { headers: HEADERS });
      case 'create-snapshot':
        return SUCCESS({
          snapshot: await createManualOpenWrtSnapshot({
            actor,
            label: body.label,
            reason: body.reason,
          }),
          message: '配置快照已保存',
        }, { headers: HEADERS });
      case 'delete-snapshot':
        await deleteOpenWrtSnapshot(body.snapshotId);
        return SUCCESS({ message: '快照已删除' }, { headers: HEADERS });
      case 'restore-snapshot':
        return SUCCESS(await restoreOpenWrtSnapshot({
          actor,
          snapshotId: body.snapshotId,
          domains: body.domains,
          reason: body.reason,
          timeoutSec: body.timeoutSec,
        }), { headers: HEADERS });
      case 'wan-reconnect':
        return SUCCESS(await reconnectOpenWrtWan({
          actor,
          interfaceName: body.interfaceName,
          mode: body.mode,
          reason: body.reason,
        }), { headers: HEADERS });
      case 'reboot':
        return SUCCESS(await rebootOpenWrtRouter({
          actor,
          reason: body.reason,
        }), { headers: HEADERS });
    }
  } catch (error) {
    return formatError(error, '执行 OpenWrt 网关操作失败');
  }
};

export function OPTIONS() {
  return handleCORS();
}
