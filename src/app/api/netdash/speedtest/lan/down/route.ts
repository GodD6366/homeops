import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { acquireLanSpeedSlot } from '@/app/server/netdash-speedtest.server';
import { CORS_HEADERS, ERROR } from '@/app/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const DEFAULT_BYTES = 32 * 1024 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;
const CHUNK_SIZE = 256 * 1024;

// 预分配不可压缩随机块，避免透明压缩虚增内网下行吞吐。
let cachedChunk: Uint8Array | null = null;
function getLanChunk(): Uint8Array {
  cachedChunk ??= new Uint8Array(randomBytes(CHUNK_SIZE));
  return cachedChunk;
}

/**
 * 内网下载测速数据流（单次最高 64 MiB，受并发槽位保护）
 * @swagger
 * /api/netdash/speedtest/lan/down:
 *   get:
 *     summary: 内网下行吞吐测速流
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可执行内网测速' }, { status: 403, headers: CORS_HEADERS });
  }

  const release = acquireLanSpeedSlot();
  if (!release) {
    return ERROR({ message: '并发内网测速连接过多，请稍候' }, { status: 429, headers: CORS_HEADERS });
  }

  const requested = Number(request.nextUrl.searchParams.get('bytes'));
  const totalBytes = Number.isFinite(requested) && requested > 0
    ? Math.min(MAX_BYTES, Math.round(requested))
    : DEFAULT_BYTES;

  const chunk = getLanChunk();
  let remaining = totalBytes;

  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (request.signal.aborted || remaining <= 0) {
        release();
        try {
          controller.close();
        } catch {
          // ignore
        }
        return;
      }
      const nextSize = Math.min(remaining, chunk.byteLength);
      remaining -= nextSize;
      controller.enqueue(nextSize === chunk.byteLength ? chunk : chunk.subarray(0, nextSize));
      if (remaining <= 0) {
        release();
        controller.close();
      }
    },
    cancel() {
      release();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store, no-transform',
      'Content-Length': String(totalBytes),
    },
  });
}

export function OPTIONS(): Response {
  return handleCORS();
}
