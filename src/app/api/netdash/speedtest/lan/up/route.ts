import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { validateWriteOrigin } from '@/app/server/auth/write-origin.server';
import { acquireLanSpeedSlot } from '@/app/server/netdash-speedtest.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'no-store, no-transform' };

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
 * 内网上传测速接收端点（流式丢弃载荷，不落盘不缓存）
 * @swagger
 * /api/netdash/speedtest/lan/up:
 *   post:
 *     summary: 内网上行吞吐测速接收流
 *     tags: [NetDash]
 */
export async function POST(request: NextRequest): Promise<Response> {
  // 此端点在 Proxy 匹配范围外，必须先校验来源再读取上传流。
  const rejection = validateWriteOrigin(request);
  if (rejection) return rejection;
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可执行内网测速' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }

  const release = acquireLanSpeedSlot();
  if (!release) {
    return ERROR({ message: '并发内网测速连接过多，请稍候' }, { status: 429, headers: HEADERS });
  }

  const startedAt = performance.now();
  let bytes = 0;
  try {
    const reader = request.body?.getReader();
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          bytes += value.byteLength;
          if (bytes > MAX_UPLOAD_BYTES) {
            await reader.cancel();
            return ERROR({ message: '单次上传测速块超出 64 MiB 限制' }, { status: 413, headers: HEADERS });
          }
        }
      }
    }
    const seconds = Math.max(0.001, (performance.now() - startedAt) / 1000);
    const mbps = seconds > 0.005 ? Math.round(((bytes * 8) / 1e6 / seconds) * 10) / 10 : 0;
    return SUCCESS({ ok: true, bytes, seconds: Math.round(seconds * 100) / 100, mbps }, { headers: HEADERS });
  } catch (error) {
    if (request.signal.aborted) {
      return ERROR({ message: '上传测速已取消' }, { status: 499, headers: HEADERS });
    }
    console.error('内网上传测速流读取失败:', error);
    return ERROR({ message: '上传流中断' }, { status: 400, headers: HEADERS });
  } finally {
    release();
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
