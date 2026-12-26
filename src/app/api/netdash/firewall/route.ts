import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashSession } from '@/app/server/auth/netdash-guard.server';
import { getFirewall } from '@/app/server/netdash-firewall.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * @swagger
 * /api/netdash/firewall:
 *   get:
 *     summary: 管理员只读查看 OpenWrt 安全域、转发和防火墙规则
 *     tags: [NetDash]
 */
export async function GET(request: Request) {
  try {
    const guard = await requireNetDashSession(request.headers);
    if (!guard.ok) return guard.response;
    return SUCCESS(await getFirewall(), { headers: HEADERS });
  } catch (error) {
    const code = error instanceof Error && 'ubusCode' in error ? error.ubusCode : undefined;
    console.error('读取 OpenWrt 防火墙配置失败', code ?? '配置或连接异常');
    const message = code === 6 ? '路由器未授权读取 firewall 配置，请检查 UCI 读取权限'
      : '无法读取防火墙配置，请检查 OpenWrt 数据源和连接';
    return ERROR({ message }, { status: 502, headers: HEADERS });
  }
}

export function OPTIONS() {
  return handleCORS();
}
