import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { streamInfraOverview } from '@/app/api/netdash/infra/overview-stream';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { getInfraServersOverview } from '@/app/server/netdash-infra.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

import type { HostMetricsSnapshot } from '@/app/types/netdash-infra.type';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * @swagger
 * /api/netdash/infra/servers:
 *   get:
 *     summary: 读取多主机服务器实时监控指标（CPU / 内存 / 负载 / 温度 / 磁盘 / 网络）
 *     description: 概览请求可用 Accept 选择 application/x-ndjson，逐台接收预览后再接收完整快照。
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    const hostId = request.nextUrl.searchParams.get('hostId')?.trim() || undefined;
    const forceRefresh = request.nextUrl.searchParams.get('refresh') === '1';
    if (request.headers.get('accept') === 'application/x-ndjson') {
      return streamInfraOverview<HostMetricsSnapshot>(onPreview => getInfraServersOverview({ hostId, forceRefresh, onPreview }));
    }
    const data = await getInfraServersOverview({ hostId, forceRefresh });
    return SUCCESS(data, { headers: HEADERS });
  } catch (error) {
    console.error('读取多主机服务器监控数据失败:', error);
    return ERROR(
      { message: error instanceof Error ? error.message : '读取服务器监控数据失败' },
      { status: 500, headers: HEADERS },
    );
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
