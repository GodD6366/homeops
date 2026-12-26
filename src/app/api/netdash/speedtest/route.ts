import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  deleteSpeedtestHistory,
  getSpeedtestDashboard,
  saveSpeedtestConfig,
} from '@/app/server/netdash-speedtest.server';
import type { SpeedtestMode } from '@/app/types/netdash-speedtest.type';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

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

function parseMode(raw: string | null): SpeedtestMode | 'all' {
  if (raw === 'wan' || raw === 'lan' || raw === 'proxy') return raw;
  return 'all';
}

/**
 * NetDash 内置网络测速状态、配置与历史查询
 * @swagger
 * /api/netdash/speedtest:
 *   get:
 *     summary: 获取内置测速配置、最新结果、持久历史与运行状态
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    await applyAppConfigEnvOverrides();
    const { searchParams } = request.nextUrl;
    const mode = parseMode(searchParams.get('mode'));
    const limitParam = Number(searchParams.get('limit'));
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(500, Math.round(limitParam)) : 100;
    const canEdit = guard.ctx.isOwner || guard.ctx.scopes.includes('netdash:write') || guard.ctx.scopes.includes('*');
    const data = await getSpeedtestDashboard({ mode, limit, canEdit });
    if (!guard.ctx.isOwner) {
      data.proxy = {
        available: false,
        reason: '仅管理员会话可查看代理节点并发起代理测速',
        configuredGroup: '',
        hasConfiguredGroup: false,
        selectorGroups: [],
        nodes: [],
      };
    }
    return SUCCESS(data, { headers: HEADERS });
  } catch (error) {
    console.error('读取内置测速数据失败:', error);
    return ERROR({ message: '读取测速数据失败' }, { status: 500, headers: HEADERS });
  }
}

/**
 * 更新内置测速配置（定时任务、达标阈值、Bark 告警、节点偏好、代理测速策略组）
 * @swagger
 * /api/netdash/speedtest:
 *   put:
 *     summary: 更新内置测速配置
 *     tags: [NetDash]
 */
export async function PUT(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可修改测速配置' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: HEADERS });
  }
  try {
    const body: unknown = await request.json();
    const config = await saveSpeedtestConfig(body);
    return SUCCESS({ config, message: '测速配置已保存' }, { headers: HEADERS });
  } catch (error) {
    console.error('保存内置测速配置失败:', error);
    return ERROR(
      { message: error instanceof Error ? error.message : '保存测速配置失败' },
      { status: 400, headers: HEADERS },
    );
  }
}

/**
 * 删除单条或清空测速历史记录
 * @swagger
 * /api/netdash/speedtest:
 *   delete:
 *     summary: 删除指定或全部测速历史记录
 *     tags: [NetDash]
 */
export async function DELETE(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可删除测速历史' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  try {
    const { searchParams } = request.nextUrl;
    const clearAll = searchParams.get('all') === '1';
    const id = searchParams.get('id')?.trim();
    if (!clearAll && !id) {
      return ERROR({ message: '请指定要删除的记录 id 或传入 all=1' }, { status: 400, headers: HEADERS });
    }
    const result = await deleteSpeedtestHistory(clearAll ? undefined : id);
    return SUCCESS(result, { headers: HEADERS });
  } catch (error) {
    console.error('删除测速历史失败:', error);
    return ERROR({ message: '删除测速历史失败' }, { status: 500, headers: HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
