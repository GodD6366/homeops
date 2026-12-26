import type { AuthContext } from '@/app/server/auth/guard.server';
import type { OpenWrtUbusCall } from '@/app/server/netdash-openwrt.server';

const MAC = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

function isMbps(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1000;
}

function failure(status: number, error: string) {
  return Response.json({ error }, { status });
}

export async function handleUploadLimits(
  request: Request,
  session: Pick<AuthContext, 'authenticated' | 'principal' | 'isOwner'>,
  call: OpenWrtUbusCall,
): Promise<Response> {
  if (!session.authenticated || session.principal !== 'session') return failure(401, '请先登录');
  if (!session.isOwner) return failure(403, '仅管理员可操作');

  const write = request.method === 'POST';
  let args: Record<string, unknown> = {};
  if (write) {
    const headers = request.headers;
    const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? new URL(request.url).host;
    const protocol = headers.get('x-forwarded-proto') ?? new URL(request.url).protocol.slice(0, -1);
    if (headers.get('origin') !== `${protocol}://${host}`) return failure(403, '仅允许同源请求');
    if (headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure(415, '请使用 application/json');
    }
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || !('mac' in body) || !('mbps' in body)
      || typeof body.mac !== 'string' || !MAC.test(body.mac)
      || (body.mbps !== null && !isMbps(body.mbps))) {
      return failure(400, '请提供冒号分隔的 MAC，Mbps 应为 1–1000 的整数或 null');
    }
    args = { mac: body.mac.toUpperCase(), mbps: body.mbps ?? 0 };
  }

  try {
    const result = await call({ object: 'homeops.upload', method: write ? 'set' : 'list', args });
    if (typeof result.error === 'string' && result.error) return failure(502, result.error);
    const raw = result.limits;
    if ('error' in result || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return failure(502, '路由器限速数据格式错误');
    }
    const limits: Record<string, number> = {};
    for (const [mac, mbps] of Object.entries(raw)) {
      if (!MAC.test(mac) || !isMbps(mbps)) return failure(502, '路由器限速数据格式错误');
      limits[mac.toUpperCase()] = mbps;
    }
    return Response.json({ limits }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Error && 'ubusCode' in error && error.ubusCode === 6) {
      return failure(502, 'OpenWrt 未授权设备限速，请检查 homeops-upload 权限');
    }
    return failure(502, 'OpenWrt 上传限速服务不可用');
  }
}
