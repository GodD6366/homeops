import { CORS_HEADERS } from '@/app/utils';

/** 仅在路由完成鉴权后调用。预览按主机分行，最后一行始终是完整结果或错误。 */
export function streamInfraOverview<T>(
  load: (preview: (host: T, index: number, total: number) => void) => Promise<unknown>,
): Response {
  const encoder = new TextEncoder();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (record: unknown) => {
        if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(record) + '\n'));
      };
      try {
        const data = await load((host, index, total) => send({ host, index, total }));
        send({ data });
      } catch (error) {
        console.error('读取基础设施概览失败', error);
        send({ error: '无法更新主机数据，请稍后重试' });
      } finally {
        if (!cancelled) controller.close();
      }
    },
    cancel() { cancelled = true; },
  });
  return new Response(body, { headers: {
    ...CORS_HEADERS, 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'private, no-store, no-transform',
    'X-Accel-Buffering': 'no',
  } });
}
