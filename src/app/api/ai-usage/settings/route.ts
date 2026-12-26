import { requireScope } from '@/app/server/auth/guard.server';
import { NextRequest } from 'next/server';

import {
  getAiUsageConfigForDisplay,
  updateAiUsageConfig,
} from '@/app/server/ai-usage-config.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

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

/**
 * AI 用量监控（sub2api）配置读写接口
 */
export const GET = async (request: Request): Promise<Response> => {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  try {
    const config = await getAiUsageConfigForDisplay();
    return SUCCESS({ config }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('读取 AI 用量配置失败:', error);
    return ERROR({ message: '读取 AI 用量配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const PUT = async (request: NextRequest): Promise<Response> => {
  const guard = await requireScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  if (!isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: CORS_HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: CORS_HEADERS });
  }
  try {
    const body = await request.json() as Record<string, unknown>;
    const config = await updateAiUsageConfig(body);
    return SUCCESS({ config, message: 'AI 用量配置已保存' }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('保存 AI 用量配置失败:', error);
    return ERROR(
      { message: error instanceof Error ? error.message : 'AI 用量配置保存失败' },
      { status: 500, headers: CORS_HEADERS },
    );
  }
};

export function OPTIONS() {
  return handleCORS();
}
