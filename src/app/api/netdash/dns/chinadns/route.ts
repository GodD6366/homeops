import { NextRequest } from 'next/server';
import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  checkChinaDnsDomain,
  chinaDnsConfigureInputSchema,
  configureChinaDns,
  manageChinaDnsDomain,
  readChinaDnsOverview,
  restartChinaDns,
} from '@/app/server/netdash-chinadns.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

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

const postActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('configure'),
    chinaDns: chinaDnsConfigureInputSchema.shape.chinaDns,
    trustDns: chinaDnsConfigureInputSchema.shape.trustDns,
    timeoutSec: chinaDnsConfigureInputSchema.shape.timeoutSec,
    cache: chinaDnsConfigureInputSchema.shape.cache,
    cacheStale: chinaDnsConfigureInputSchema.shape.cacheStale,
  }),
  z.object({
    action: z.literal('restart'),
  }),
  z.object({
    action: z.literal('add-domain'),
    domain: z.string().trim().min(1, '请输入域名或网址').max(512),
  }),
  z.object({
    action: z.literal('remove-domain'),
    domain: z.string().trim().min(1, '请指定要移除的域名').max(512),
  }),
  z.object({
    action: z.literal('check-domain'),
    domain: z.string().trim().min(1, '请输入要检查的域名').max(512),
  }),
]);

function firstZodMessage(error: z.ZodError): string {
  return error.issues[0]?.message || '请检查 ChinaDNS-NG 参数格式';
}

function mapErrorStatus(error: unknown): { status: number; message: string } {
  if (error instanceof Error) {
    if ('ubusCode' in error && (error as { ubusCode?: number }).ubusCode === 6) {
      return { status: 502, message: 'OpenWrt 未授权 ChinaDNS-NG 或分流规则权限，请检查 rpcd ACL' };
    }
    if (error.message.includes('有效域名') || error.message.includes('受保护') || error.message.includes('不在 HomeOps 托管')) {
      return { status: 400, message: error.message };
    }
    return { status: 502, message: error.message };
  }
  return { status: 502, message: 'OpenWrt ChinaDNS-NG 服务不可用' };
}

/**
 * ChinaDNS-NG 统一管理读接口（运行状态 + 托管分流域名 + 域名命中检查）
 * @swagger
 * /api/netdash/dns/chinadns:
 *   get:
 *     summary: 读取 ChinaDNS-NG 运行状态、托管分流域名或检查单域名分流命中
 *     tags: [NetDash]
 */
export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可查看 ChinaDNS-NG 设置' }, { status: 403, headers: HEADERS });
  }

  try {
    const { searchParams } = new URL(request.url);
    const checkDomain = searchParams.get('checkDomain');
    if (checkDomain !== null) {
      const checked = await executeOpenWrtUbus((call) => checkChinaDnsDomain(call, checkDomain));
      return SUCCESS(checked, { headers: HEADERS });
    }
    const overview = await executeOpenWrtUbus((call) => readChinaDnsOverview(call));
    return SUCCESS(overview, { headers: HEADERS });
  } catch (error) {
    console.error('读取 ChinaDNS-NG 管理数据失败:', error);
    const { status, message } = mapErrorStatus(error);
    return ERROR({ message }, { status, headers: HEADERS });
  }
};

/**
 * ChinaDNS-NG 统一管理写接口（配置上游/缓存 / 分流域名增删 / 域名检查 / 重启服务）
 * @swagger
 * /api/netdash/dns/chinadns:
 *   post:
 *     summary: 修改 ChinaDNS-NG 配置、管理托管分流域名或重启服务
 *     tags: [NetDash]
 */
export const POST = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可修改 ChinaDNS-NG 配置' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '仅允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 application/json' }, { status: 415, headers: HEADERS });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return ERROR({ message: '请求内容不是有效 JSON' }, { status: 400, headers: HEADERS });
  }

  const parsed = postActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return ERROR({ message: firstZodMessage(parsed.error) }, { status: 400, headers: HEADERS });
  }

  try {
    const payload = parsed.data;
    switch (payload.action) {
      case 'configure': {
        const result = await executeOpenWrtUbus((call) => configureChinaDns(call, {
          chinaDns: payload.chinaDns,
          trustDns: payload.trustDns,
          timeoutSec: payload.timeoutSec,
          cache: payload.cache,
          cacheStale: payload.cacheStale,
        }));
        return SUCCESS({
          message: 'ChinaDNS-NG 配置已保存并完成重启校验',
          ...result,
        }, { headers: HEADERS });
      }
      case 'restart': {
        const result = await executeOpenWrtUbus((call) => restartChinaDns(call));
        return SUCCESS({
          message: 'ChinaDNS-NG 服务已重启并确认运行中',
          ...result,
        }, { headers: HEADERS });
      }
      case 'add-domain': {
        const result = await executeOpenWrtUbus((call) => manageChinaDnsDomain(call, payload.domain, 'add'));
        return SUCCESS({
          message: `已将 ${result.domain} 加入 ChinaDNS-NG 分流域名并重启生效`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'remove-domain': {
        const result = await executeOpenWrtUbus((call) => manageChinaDnsDomain(call, payload.domain, 'remove'));
        return SUCCESS({
          message: result.linkedPolicy
            ? `已移除 ${result.domain} 的 DNS 分流及关联策略（${result.linkedPolicy}）`
            : `已将 ${result.domain} 从 ChinaDNS-NG 分流域名移除并重启生效`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'check-domain': {
        const result = await executeOpenWrtUbus((call) => checkChinaDnsDomain(call, payload.domain));
        return SUCCESS(result, { headers: HEADERS });
      }
    }
  } catch (error) {
    console.error('执行 ChinaDNS-NG 管理操作失败:', error);
    const { status, message } = mapErrorStatus(error);
    return ERROR({ message }, { status, headers: HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
