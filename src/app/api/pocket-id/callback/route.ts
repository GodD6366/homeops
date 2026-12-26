import { handleCORS } from '@/app/api/cors-handler';
import { auth } from '@/app/server/auth/auth.server';

/** 对外固定的 OIDC 回调地址；由 Better Auth 插件完成验证并签发原有 Session。 */
export function GET(request: Request) {
  const url = new URL(request.url);
  url.pathname = '/api/auth/pocket-id/callback';
  return auth.handler(new Request(url, { headers: request.headers }));
}

export function OPTIONS() {
  return handleCORS();
}
