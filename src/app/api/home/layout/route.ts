import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { getUserHomeLayout, saveUserHomeLayout } from '@/app/server/home-layout.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

export const dynamic = 'force-dynamic';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * 首页用户布局配置查询接口
 * @swagger
 * /api/home/layout:
 *   get:
 *     summary: 读取当前登录用户的首页区块显隐与排序配置
 *     tags: [Home]
 */
export async function GET(request: NextRequest) {
  try {
    const session = await getSessionAuthContext(request.headers);
    if (!session.authenticated || session.principal !== 'session' || !session.userId) {
      return ERROR({ message: '请先登录' }, { status: 401, headers: HEADERS });
    }
    const layout = await getUserHomeLayout(session.userId);
    return SUCCESS({ layout, isOwner: session.isOwner }, { headers: HEADERS });
  } catch (error) {
    console.error('读取首页布局配置失败:', error);
    return ERROR({ message: '读取首页布局配置失败' }, { status: 500, headers: HEADERS });
  }
}

/**
 * 首页用户布局配置保存接口
 * @swagger
 * /api/home/layout:
 *   put:
 *     summary: 保存当前登录用户的首页区块显隐与排序配置
 *     tags: [Home]
 */
export async function PUT(request: NextRequest) {
  try {
    const session = await getSessionAuthContext(request.headers);
    if (!session.authenticated || session.principal !== 'session' || !session.userId) {
      return ERROR({ message: '请先登录' }, { status: 401, headers: HEADERS });
    }
    const body: unknown = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return ERROR({ message: '请求体格式无效' }, { status: 400, headers: HEADERS });
    }
    const layout = await saveUserHomeLayout(session.userId, body);
    return SUCCESS({ layout }, { headers: HEADERS });
  } catch (error) {
    console.error('保存首页布局配置失败:', error);
    const message = error instanceof Error ? error.message : '保存首页布局配置失败';
    const isClientError = /格式无效|重复|无效/.test(message);
    return ERROR({ message }, { status: isClientError ? 400 : 500, headers: HEADERS });
  }
}

export function OPTIONS() {
  return handleCORS();
}
