import { headers } from 'next/headers';

import { handleCORS } from '@/app/api/cors-handler';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { getHomeServiceIcon } from '@/app/server/home-icons.server';
import { CORS_HEADERS, ERROR } from '@/app/utils';

export const dynamic = 'force-dynamic';

/** 代理后台已登记的服务图标，避免向浏览器暴露外部图标来源。 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ service: string }> },
): Promise<Response> {
  const context = await getSessionAuthContext(await headers());
  if (!context.authenticated) {
    return ERROR({ message: '未登录' }, { status: 401, headers: CORS_HEADERS });
  }

  try {
    const { service } = await params;
    const icon = await getHomeServiceIcon(service);
    if (!icon) {
      return ERROR({ message: '服务图标不存在' }, { status: 404, headers: CORS_HEADERS });
    }

    return new Response(Uint8Array.from(icon.body).buffer, {
      headers: {
        ...CORS_HEADERS,
        'Cache-Control': 'private, max-age=86400, stale-while-revalidate=604800',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Content-Type': icon.contentType,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    console.error('获取 Homepage 服务图标失败:', error instanceof Error ? error.message : String(error));
    return ERROR({ message: '服务图标加载失败' }, { status: 502, headers: CORS_HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
