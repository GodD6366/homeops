import { requireScope } from '@/app/server/auth/guard.server';
import { NextRequest } from 'next/server';
import { getRepositories } from '@/app/server/repositories';
import type { AIConfigPatch } from '@/app/server/repositories/ai-config.repository';
import { getMaskedConfig, mapFrontendFieldsToDb } from '@/app/server/ai-config.server';
import { SUCCESS, ERROR, CORS_HEADERS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

export const GET = async (request: Request) => {
  const guard = await requireScope(request.headers, 'aiConfig:read');
  if (!guard.ok) return guard.response;
  try {
    const result = await getMaskedConfig();
    return SUCCESS(result, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('读取 AI 配置失败:', error);
    return ERROR({ message: '读取配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const PUT = async (request: NextRequest) => {
  const guard = await requireScope(request.headers, 'aiConfig:write');
  if (!guard.ok) return guard.response;
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object') {
      return ERROR({ message: '请求数据格式错误' }, { status: 400, headers: CORS_HEADERS });
    }

    const updateData = mapFrontendFieldsToDb(body);

    if (Object.keys(updateData).length === 0) {
      return ERROR({ message: '没有需要更新的字段' }, { status: 400, headers: CORS_HEADERS });
    }

    await getRepositories().aiConfig.updateFirst(updateData as AIConfigPatch);

    const result = await getMaskedConfig();
    return SUCCESS({ ...result, message: '配置已更新' }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('更新 AI 配置失败:', error);
    return ERROR({ message: '更新配置失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
