interface Preview<T> {
  hosts: T[];
  sampledAt: number;
  total: number;
}

/** 服务器与内嵌容器页共用。普通 JSON 兼容旧服务，流中断时不能把部分数据当作最终结果。 */
export async function fetchInfraOverview<T extends { sampledAt: number }, R extends { hosts: T[] }>(
  url: string,
  signal: AbortSignal,
  onPreview: (preview: Preview<T>) => void,
): Promise<R> {
  const res = await fetch(url, {
    cache: 'no-store', credentials: 'same-origin', signal, headers: { Accept: 'application/x-ndjson' },
  });
  if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('application/x-ndjson')) {
    const body = await res.json().catch(() => null);
    if (res.ok && body?.success && body.data) return body.data;
    throw new Error(body?.error?.message || body?.data?.message || `读取主机概览失败 (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const hosts: T[] = [];
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line) continue;
        const item = JSON.parse(line) as { data: R } | { error: string } | { host: T; index: number; total: number };
        if ('error' in item) throw new Error(item.error);
        if ('data' in item) return item.data;
        hosts[item.index] = item.host;
        const ready = hosts.filter(Boolean);
        onPreview({ hosts: ready, sampledAt: Math.max(...ready.map(host => host.sampledAt)), total: item.total });
      }
    }
    signal.throwIfAborted();
    throw new Error('主机数据传输中断，请刷新重试');
  } finally {
    reader.releaseLock();
  }
}
