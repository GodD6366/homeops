import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { getInfraDriveOverview } from '@/app/server/netdash-infra.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * @swagger
 * /api/netdash/infra/drive:
 *   get:
 *     summary: 飞牛 NAS / Linux 存储只读监测（存储池、物理磁盘、容量、实时读写与 SMART 健康）
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    const hostId = request.nextUrl.searchParams.get('hostId')?.trim() || undefined;
    const forceRefresh = request.nextUrl.searchParams.get('refresh') === '1';
    const data = await getInfraDriveOverview({ hostId, forceRefresh });
    return SUCCESS(data, { headers: HEADERS });
  } catch (error) {
    console.error('读取只读存储监测数据失败:', error);
    return ERROR(
      { message: error instanceof Error ? error.message : '读取存储监测数据失败' },
      { status: 500, headers: HEADERS },
    );
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
