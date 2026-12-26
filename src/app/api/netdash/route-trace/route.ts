import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashSession } from '@/app/server/auth/netdash-guard.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { getNetworkFlows, getProxyDashboard } from '@/app/server/netdash-flows.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleRouteTrace } from '@/app/server/netdash-route-trace.server';

/**
 * @swagger
 * /api/netdash/route-trace:
 *   get:
 *     summary: 仅管理员会话读取当前代理连接和近期 DNS 查询
 *     tags: [NetDash]
 *     parameters:
 *       - in: query
 *         name: dashboard
 *         schema: { type: string, enum: ['proxy'] }
 *         description: V2 代理面板需要的策略组、节点和连接统计
 *       - in: query
 *         name: devices
 *         schema: { type: string, enum: ['1'] }
 *         description: 设备视角和 DNS 服务卡附带最近 300 条 DNS 查询及可确认的转发地址和处理耗时
 */
export async function GET(request: Request) {
  const headers = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };
  try {
    const guard = await requireNetDashSession(request.headers);
    if (!guard.ok) return guard.response;
    const params = new URL(request.url).searchParams;
    if (params.get('dashboard') === 'proxy') return SUCCESS(await getProxyDashboard(), { headers });
    const includeDns = params.get('devices') === '1';
    return SUCCESS(await getNetworkFlows(includeDns), { headers });
  } catch {
    console.error('获取 NetDash 实时链路失败');
    return ERROR({ message: '无法读取实时链路，请检查 OpenWrt 配置' }, { status: 502, headers });
  }
}

/**
 * @swagger
 * /api/netdash/route-trace:
 *   post:
 *     summary: 追踪域名，或按确认的目标写入并回读分流规则
 *     description: 仅限同源管理员会话。inspect 支持通过 Accept 选择 application/x-ndjson 获取进度及最终结果。写操作只返回 JSON。
 *     tags: [NetDash]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [domain, stage]
 *             properties:
 *               domain: { type: string }
 *               stage: { type: string, enum: [inspect, dns, policy, dual, remove] }
 *               policy: { type: string }
 *     responses:
 *       200:
 *         description: 链路快照，或按行传输的进度及结果
 */
async function handle(request: Request) {
  try {
    const guard = await requireNetDashSession(request.headers);
    if (!guard.ok) return guard.response;
    const session = guard.ctx;
    return await handleRouteTrace(request, session, (rpc) => executeOpenWrtUbus((call) => call(rpc)));
  } catch {
    return Response.json({ error: '管理员会话校验失败' }, { status: 500 });
  }
}

export { handle as POST };

export function OPTIONS() {
  return handleCORS();
}
