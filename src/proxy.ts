import { NextResponse } from 'next/server';
import { validateWriteOrigin } from '@/app/server/auth/write-origin.server';
import type { NextRequest } from 'next/server';

/**
 * 安全边界（阶段二）：
 * - 删除全局 wildcard CORS（不再由中间件设置任何 CORS 头）。
 * - Cookie 写请求强制同源校验：Origin 必须匹配 Host 或受信任来源
 *   （BETTER_AUTH_URL / ADMIN_ALLOWED_ORIGINS）；无 Origin 的 CLI 请求必须携带 Bearer Token。
 * - 认证端点使用 Token/Bearer 或自身签发 Cookie，不在此列。
 * - 局域网免 Token 端点：无 Origin 且无 Bearer 的请求交给路由按来源 IP 判定（浏览器仍走同源校验）。
 */

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// 不使用 Session Cookie 的路径：
// - /api/auth/*：认证端点本身签发 Cookie
const TOKEN_DRIVEN_PATHS = [/^\/api\/auth\//];


export function proxy(request: NextRequest) {
  if (!WRITE_METHODS.has(request.method)) return NextResponse.next();
  const pathname = request.nextUrl.pathname;
  if (TOKEN_DRIVEN_PATHS.some((pattern) => pattern.test(pathname))) {
    return NextResponse.next();
  }

  return validateWriteOrigin(request, false) ?? NextResponse.next();
}

export const config = {
  // 仅上传测速在 Route Handler 内执行相同来源检查，避免 Next.js 缓冲大请求体。
  matcher: ['/api', '/api/((?!netdash/speedtest/lan/up/?$).*)'],
};
