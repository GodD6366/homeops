import { NextRequest } from 'next/server';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { getNetDashDashboardResult } from '@/app/server/netdash-dashboard.server';
import { getMeshSnapshot } from '@/app/server/netdash-mesh.server';
import { SUCCESS, CORS_HEADERS } from '@/app/utils';
import { handleCORS } from '../cors-handler';

/**
 * @swagger
 * /api/netdash:
 *   get:
 *     summary: 读取网络仪表盘，管理员会话可附带小米 AP 拓扑
 *     tags: [NetDash]
 *     parameters:
 *       - in: query
 *         name: mesh
 *         schema: { type: string, enum: ['1'] }
 */
export const GET = async (request: NextRequest) => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  await applyAppConfigEnvOverrides();
  const includeMesh = guard.ctx.isOwner && guard.ctx.principal === 'session' && request.nextUrl.searchParams.get('mesh') === '1';
  const [result, mesh] = await Promise.all([getNetDashDashboardResult(), includeMesh ? getMeshSnapshot() : undefined]);
  return SUCCESS({ ...result, mesh, canEdit: guard.ctx.isOwner }, {
    headers: { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' },
  });
};

// 处理 OPTIONS 请求
export const OPTIONS = async (): Promise<Response> => {
  return handleCORS();
};
