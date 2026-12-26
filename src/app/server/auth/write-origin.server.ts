import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

function jsonResponse(pathname: string, status: number, message: string): NextResponse {
  if (pathname === '/api/netdash/upload-limits' || pathname === '/api/netdash/device-limits' || pathname === '/api/netdash/route-trace') {
    return NextResponse.json({ error: message }, { status });
  }
  return NextResponse.json(
    { success: false, code: status, data: { message } },
    { status },
  );
}

function resolveTrustedOrigins(): string[] {
  const origins = [
    process.env.BETTER_AUTH_URL,
    ...(process.env.ADMIN_ALLOWED_ORIGINS ?? '').split(/[\s,]+/),
  ]
    .map((origin) => origin?.trim() ?? '')
    .filter((origin) => origin.length > 0 && /^https?:\/\//.test(origin));
  return [...new Set(origins)];
}

/** 统一检查写请求来源。流式测速在路由内调用，以免 Proxy 复制整个上传体。 */
export function validateWriteOrigin(request: NextRequest, allowLan = false): NextResponse | null {
  const { headers, nextUrl: { pathname } } = request;
  const origin = headers.get('origin');
  if (origin) {
    // 浏览器写请求：Origin 必须与 Host 同源，或属于受信任来源。
    const host = headers.get('host');
    const trusted = resolveTrustedOrigins();
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      return jsonResponse(pathname, 403, '非法的 Origin');
    }
    const matchesHost = Boolean(host && originHost === host);
    const matchesTrusted = trusted.some((trustedOrigin) => {
      try {
        return new URL(trustedOrigin).host === originHost;
      } catch {
        return false;
      }
    });
    if (!matchesHost && !matchesTrusted) {
      return jsonResponse(pathname, 403, '跨源写请求被拒绝');
    }
    return null;
  }

  // 无 Origin：非浏览器（CLI/脚本）写请求必须携带 Bearer Token。
  const authorization = headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ') && !allowLan) {
    return jsonResponse(pathname, 401, '缺少 Bearer Token：CLI 写请求必须使用 API Token 认证');
  }
  return null;
}
