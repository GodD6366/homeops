import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { getClashRules } from '@/app/server/netdash-clash.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * Nikki / Mihomo 分流规则分页查询接口
 * @swagger
 * /api/netdash/clash/rules:
 *   get:
 *     summary: 分页筛选 Mihomo 生效分流规则、规则集提供者与 Nikki UCI 自定义规则
 *     tags: [NetDash]
 *     parameters:
 *       - in: query
 *         name: query
 *         schema: { type: string }
 *       - in: query
 *         name: type
 *         schema: { type: string }
 *       - in: query
 *         name: proxy
 *         schema: { type: string }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, minimum: 0 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200 }
 *       - in: query
 *         name: refresh
 *         schema: { type: string, enum: ['1'] }
 */
export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可查看分流规则明细' }, { status: 403, headers: HEADERS });
  }

  try {
    await applyAppConfigEnvOverrides();
    const params = request.nextUrl.searchParams;
    const offsetRaw = Number(params.get('offset') ?? '0');
    const limitRaw = Number(params.get('limit') ?? '100');
    const data = await getClashRules({
      query: params.get('query') ?? undefined,
      type: params.get('type') ?? undefined,
      proxy: params.get('proxy') ?? undefined,
      offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
      limit: Number.isFinite(limitRaw) ? limitRaw : 100,
      refresh: params.get('refresh') === '1',
    });
    return SUCCESS(data, { headers: HEADERS });
  } catch (error) {
    console.error('读取 Mihomo 分流规则失败:', error);
    const message = error instanceof Error ? error.message : '读取分流规则失败';
    return ERROR({ message }, { status: 502, headers: HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
