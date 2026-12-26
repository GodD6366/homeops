import { NextRequest } from 'next/server';

import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  createEmptyNetDashTrends,
  getNetDashTrends,
} from '@/app/server/netdash-metrics.server';
import { SUCCESS, CORS_HEADERS } from '@/app/utils';
import { handleCORS } from '../../cors-handler';

/**
 * NetDash 时序趋势查询接口
 */
export const GET = async (request: NextRequest) => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  const { searchParams } = new URL(request.url);
  const hours = Number(searchParams.get('hours') ?? 24);
  const rangeMs = Math.min(168, Math.max(1, Number.isFinite(hours) ? hours : 24)) * 60 * 60_000;
  try {
    const data = await getNetDashTrends(rangeMs);
    return SUCCESS({ data }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('读取 NetDash 趋势失败:', error);
    return SUCCESS({
      data: createEmptyNetDashTrends(rangeMs),
    }, { headers: CORS_HEADERS });
  }
};

export const OPTIONS = async (): Promise<Response> => {
  return handleCORS();
};
