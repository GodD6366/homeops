import { NextRequest } from 'next/server';
import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  runProxySpeedtest,
  runWanSpeedtest,
} from '@/app/server/netdash-speedtest.server';
import type { SpeedtestStreamEvent } from '@/app/types/netdash-speedtest.type';
import { CORS_HEADERS, ERROR } from '@/app/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const streamRequestSchema = z.object({
  mode: z.enum(['wan', 'proxy']).default('wan'),
  serverId: z.string().trim().regex(/^\d{1,12}$/).optional(),
  node: z.string().trim().max(128).optional(),
  streams: z.number().int().min(1).max(8).optional(),
  source: z.enum(['cloudflare', 'vultr', 'cachefly']).optional(),
});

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
 * 启动按需外网 / 代理测速，通过 SSE 实时推送采样与最终结果
 * @swagger
 * /api/netdash/speedtest/stream:
 *   post:
 *     summary: 流式执行按需外网或代理测速（SSE）
 *     tags: [NetDash]
 */
export async function POST(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可发起主动测速' }, { status: 403, headers: CORS_HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: CORS_HEADERS });
  }

  let parsedBody: z.infer<typeof streamRequestSchema>;
  try {
    const text = await request.text();
    const raw = text.trim() ? (JSON.parse(text) as unknown) : {};
    parsedBody = streamRequestSchema.parse(raw);
  } catch {
    return ERROR({ message: '测速参数无效' }, { status: 400, headers: CORS_HEADERS });
  }

  if (parsedBody.mode === 'proxy' && !guard.ctx.isOwner) {
    return ERROR({ message: '代理测速仅限管理员会话' }, { status: 403, headers: CORS_HEADERS });
  }

  await applyAppConfigEnvOverrides();

  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const onRequestAbort = () => abortController.abort();
  request.signal.addEventListener('abort', onRequestAbort, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (payload: SpeedtestStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          closed = true;
          abortController.abort();
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        request.signal.removeEventListener('abort', onRequestAbort);
        try {
          controller.close();
        } catch {
          // ignore already closed
        }
      };

      const heartbeat = setInterval(() => {
        send({ phase: 'keepalive' });
      }, 4_000);
      heartbeat.unref();

      const runner = parsedBody.mode === 'proxy'
        ? runProxySpeedtest({
          node: parsedBody.node,
          streams: parsedBody.streams,
          source: parsedBody.source,
          trigger: 'manual',
          signal: abortController.signal,
          onEvent: send,
        })
        : runWanSpeedtest({
          serverId: parsedBody.serverId,
          trigger: 'manual',
          signal: abortController.signal,
          onEvent: send,
        });

      void runner
        .catch((error) => {
          if (!abortController.signal.aborted) {
            const message = error instanceof Error ? error.message : '测速执行失败';
            send({ phase: 'error', error: message });
          }
        })
        .finally(() => {
          close();
        });
    },
    cancel() {
      abortController.abort();
      request.signal.removeEventListener('abort', onRequestAbort);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

export function OPTIONS(): Response {
  return handleCORS();
}
