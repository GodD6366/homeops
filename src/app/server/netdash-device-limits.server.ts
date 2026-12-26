import { z } from 'zod';

import type { AuthContext } from '@/app/server/auth/guard.server';
import type { OpenWrtUbusCall } from '@/app/server/netdash-openwrt.server';

const MAC = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;

const mac = z.string().regex(MAC).transform((value) => value.toUpperCase());
const policy = z.strictObject({
  upload: z.int().min(0).max(1000),
  download: z.int().min(0).max(1000),
  connections: z.int().min(0).max(65535),
  newPerSecond: z.int().min(0).max(10000),
});
export const deviceLimitSchema = policy.extend({ mac });
const policies = z.record(mac, policy);

function failure(status: number, error: string) {
  return Response.json({ error }, { status });
}

export async function handleDeviceLimits(
  request: Request,
  session: Pick<AuthContext, 'authenticated' | 'principal' | 'isOwner'>,
  call: OpenWrtUbusCall,
): Promise<Response> {
  if (!session.authenticated || session.principal !== 'session') return failure(401, '请先登录');
  if (!session.isOwner) return failure(403, '仅管理员可操作');

  const write = request.method === 'POST';
  let change: z.infer<typeof deviceLimitSchema> | undefined;
  if (write) {
    const headers = request.headers;
    const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? new URL(request.url).host;
    const protocol = headers.get('x-forwarded-proto') ?? new URL(request.url).protocol.slice(0, -1);
    if (headers.get('origin') !== `${protocol}://${host}`) return failure(403, '仅允许同源请求');
    if (headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return failure(415, '请使用 application/json');
    }
    const body = deviceLimitSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return failure(400, '请提供冒号分隔的 MAC 和四项有效的整数限制');
    change = body.data;
  }

  const result = await applyDeviceLimits(call, change);
  if ('error' in result) return failure(502, result.error);
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
}

/** 浏览器和 MCP 各自完成鉴权，复用同一份参数约束、调用和回读校验。 */
export async function applyDeviceLimits(
  call: OpenWrtUbusCall,
  change?: z.infer<typeof deviceLimitSchema>,
): Promise<{ error: string } | { policies: z.infer<typeof policies> }> {
  try {
    const result = await call({ object: 'homeops.upload', method: change ? 'configure' : 'policies', args: change ?? {} });
    if (typeof result.error === 'string' && result.error) return { error: result.error };
    const parsed = policies.safeParse(result.policies);
    if ('error' in result || !parsed.success) return { error: '路由器设备限制数据格式错误' };
    return { policies: parsed.data };
  } catch (error) {
    if (error instanceof Error && 'ubusCode' in error && error.ubusCode === 6) {
      return { error: 'OpenWrt 未授权设备限速，请检查 homeops-upload 权限' };
    }
    return { error: 'OpenWrt 设备限制服务不可用' };
  }
}
