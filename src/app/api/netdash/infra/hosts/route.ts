import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  createInfraHost,
  deleteInfraHost,
  getInfraHostSuggestions,
  listPublicInfraHosts,
  updateInfraHost,
} from '@/app/server/netdash-infra-config.server';
import { getEncryptionState } from '@/app/server/security/config-encryption.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

import type { InfraHostInput } from '@/app/types/netdash-infra.type';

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

function isJsonRequest(request: NextRequest): boolean {
  return Boolean(request.headers.get('content-type')?.toLowerCase().startsWith('application/json'));
}

/**
 * @swagger
 * /api/netdash/infra/hosts:
 *   get:
 *     summary: 读取已配置的多主机基础设施节点清单（脱敏，不含私钥或 Token）
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    const [hosts, suggestions] = await Promise.all([
      listPublicInfraHosts(),
      getInfraHostSuggestions(),
    ]);
    const encryption = getEncryptionState();
    const canEdit = guard.ctx.isOwner
      || guard.ctx.scopes.includes('*')
      || guard.ctx.scopes.includes('admin:settings');
    const canOperateDocker = guard.ctx.isOwner
      || guard.ctx.scopes.includes('*')
      || guard.ctx.scopes.includes('netdash:write');
    return SUCCESS(
      { hosts, suggestions, encryption, canEdit, canOperateDocker },
      { headers: HEADERS },
    );
  } catch (error) {
    console.error('读取基础设施主机配置失败:', error);
    return ERROR({ message: '读取主机配置失败' }, { status: 500, headers: HEADERS });
  }
}

/**
 * @swagger
 * /api/netdash/infra/hosts:
 *   post:
 *     summary: 新增基础设施监控主机（需要 admin:settings 权限）
 *     tags: [NetDash]
 */
export async function POST(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!isJsonRequest(request)) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: HEADERS });
  }
  try {
    const body = (await request.json()) as InfraHostInput;
    const host = await createInfraHost(body);
    return SUCCESS({ host, message: `已新增主机「${host.name}」` }, { status: 201, headers: HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : '新增主机失败';
    return ERROR({ message }, { status: 400, headers: HEADERS });
  }
}

/**
 * @swagger
 * /api/netdash/infra/hosts:
 *   put:
 *     summary: 更新基础设施监控主机配置（需要 admin:settings 权限）
 *     tags: [NetDash]
 */
export async function PUT(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!isJsonRequest(request)) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: HEADERS });
  }
  try {
    const body = (await request.json()) as InfraHostInput;
    const id = typeof body?.id === 'string' ? body.id.trim() : '';
    if (!id) return ERROR({ message: '缺少主机 ID' }, { status: 400, headers: HEADERS });
    const host = await updateInfraHost(id, body);
    return SUCCESS({ host, message: `已更新主机「${host.name}」` }, { headers: HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : '更新主机失败';
    const status = message.includes('未找到') ? 404 : 400;
    return ERROR({ message }, { status, headers: HEADERS });
  }
}

/**
 * @swagger
 * /api/netdash/infra/hosts:
 *   delete:
 *     summary: 删除基础设施监控主机配置（需要 admin:settings 权限）
 *     tags: [NetDash]
 */
export async function DELETE(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  try {
    const id = request.nextUrl.searchParams.get('id')?.trim() ?? '';
    if (!id) return ERROR({ message: '缺少要删除的主机 ID' }, { status: 400, headers: HEADERS });
    await deleteInfraHost(id);
    return SUCCESS({ deletedId: id, message: '主机已删除' }, { headers: HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : '删除主机失败';
    const status = message.includes('未找到') ? 404 : 400;
    return ERROR({ message }, { status, headers: HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
