import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  assignNetDashDeviceOwner,
  getNetDashDeviceOwners,
  saveNetDashDeviceOwners,
} from '@/app/server/netdash-device-owners.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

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

async function guardWriteRequest(request: NextRequest): Promise<Response | null> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可执行此操作' }, { status: 403, headers: CORS_HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: CORS_HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: CORS_HEADERS });
  }
  await applyAppConfigEnvOverrides();
  return null;
}

/**
 * 读取家庭成员与设备归属配置
 * @swagger
 * /api/netdash/device-owners:
 *   get:
 *     summary: 读取设备归属成员配置
 *     tags: [NetDash]
 */
export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    await applyAppConfigEnvOverrides();
    const data = await getNetDashDeviceOwners();
    return SUCCESS(data, {
      headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    console.error('读取设备归属配置失败:', error);
    return ERROR({ message: '读取设备归属配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

/**
 * 保存完整成员列表与设备归属映射
 * @swagger
 * /api/netdash/device-owners:
 *   put:
 *     summary: 保存设备归属成员配置
 *     tags: [NetDash]
 */
export const PUT = async (request: NextRequest): Promise<Response> => {
  const blocked = await guardWriteRequest(request);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return ERROR({ message: '请求内容不是有效 JSON' }, { status: 400, headers: CORS_HEADERS });
  }

  try {
    const result = await saveNetDashDeviceOwners(body);
    if (!result.ok) {
      return ERROR({ message: result.error }, { status: 400, headers: CORS_HEADERS });
    }
    return SUCCESS({
      message: '成员与设备归属已保存',
      ...result.data,
    }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('保存设备归属配置失败:', error);
    return ERROR({ message: '保存设备归属配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

/**
 * 单独更新一台设备的归属成员
 * @swagger
 * /api/netdash/device-owners:
 *   patch:
 *     summary: 更新单台设备的归属成员
 *     tags: [NetDash]
 */
export const PATCH = async (request: NextRequest): Promise<Response> => {
  const blocked = await guardWriteRequest(request);
  if (blocked) return blocked;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return ERROR({ message: '请求内容不是有效 JSON' }, { status: 400, headers: CORS_HEADERS });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return ERROR({ message: '请求体必须是 JSON 对象' }, { status: 400, headers: CORS_HEADERS });
  }
  const record = body as Record<string, unknown>;
  if (typeof record.mac !== 'string') {
    return ERROR({ message: '缺少有效的设备 MAC 地址' }, { status: 400, headers: CORS_HEADERS });
  }
  if (record.personId !== null && record.personId !== undefined && typeof record.personId !== 'string') {
    return ERROR({ message: '成员标识格式无效' }, { status: 400, headers: CORS_HEADERS });
  }

  try {
    const result = await assignNetDashDeviceOwner(
      record.mac,
      typeof record.personId === 'string' ? record.personId : null,
    );
    if (!result.ok) {
      return ERROR({ message: result.error }, { status: 400, headers: CORS_HEADERS });
    }
    return SUCCESS({
      message: '设备归属已更新',
      ...result.data,
    }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('更新单台设备归属失败:', error);
    return ERROR({ message: '更新设备归属失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const OPTIONS = async (): Promise<Response> => {
  return handleCORS();
};
