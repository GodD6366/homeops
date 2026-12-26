import { tr } from "../../i18n/index.ts";
import type { SpeedSample } from "../../engine/liveAdapter";
import { buildLanUploadPayload, lanUploadChunk } from "./homeopsSpeedApi";

/** 只描述可观察到的地址和转发迹象，域名可能通过内网 DNS 解析。 */
export function describeLanPath(host: string, forwarded = false) {
  if (forwarded) return { label: tr("可能经反向代理"), warn: true };
  if (host === "localhost" || host === "[::1]" || /^127\.[\d.]+$/.test(host)) {
    return { label: tr("本机回环"), warn: false };
  }
  if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)[\d.]+$/.test(host)
    || /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/i.test(host)) {
    return { label: tr("内网地址"), warn: false };
  }
  return { label: /^[\d.]+$|^\[/.test(host) ? tr("其他 IP 地址") : tr("域名访问"), warn: true };
}

/** 反代可能合并或移除计时头，缺少有效值时保留原始 HTTP 耗时。 */
export function correctedRtt(elapsed: number, headers: Headers) {
  const timing = headers.get("server-timing") ?? "";
  const duration = Number(/(?:^|,)\s*netdash;dur=([\d.]+)\s*(?:,|$)/i.exec(timing)?.[1]);
  return duration > 0 && duration < elapsed ? elapsed - duration : elapsed;
}

const MIN_BYTES = 128 * 1024;
const MAX_BYTES = 4 * 1024 * 1024;
const UPLOAD_MS = 3000;

/** 两路共用计时窗口，仅统计服务端确认收到的字节。 */
export async function measureUpload(signal: AbortSignal, onSample: (samples: SpeedSample[]) => void) {
  // 复用不可变 Blob，避免浏览器为每个并发请求复制一份大数组。
  const payload = new Blob([buildLanUploadPayload(MAX_BYTES)]);
  const samples: SpeedSample[] = [];
  const start = performance.now();
  let bytes = 0;
  let lastBytes = 0;
  let lastTime = start;
  let error: string | null = null;
  let limit = MAX_BYTES;

  async function worker() {
    let size = MIN_BYTES;
    let sent = 0;
    // 两路合计不超过历史记录允许的 2 GiB。
    while (!signal.aborted && sent < 1024 ** 3) {
      const before = performance.now();
      const remaining = UPLOAD_MS - (before - start);
      if (remaining <= 0) break;
      size = Math.min(size, limit, 1024 ** 3 - sent);
      try {
        const received = await lanUploadChunk(size === MAX_BYTES ? payload : payload.slice(0, size), signal, remaining + 2000);
        if (signal.aborted) return;
        if (!received) {
          if (size <= MIN_BYTES) throw new Error(tr("上传块超出服务器限制"));
          limit = Math.min(limit, size / 2);
          continue;
        }
        bytes += received;
        sent += received;
        const now = performance.now();
        // 快速链路增大块以摊薄请求开销，慢速链路缩小块以避免超时。
        const duration = now - before;
        if (duration < 150) size *= 2;
        else if (duration > 600) size = Math.max(MIN_BYTES, size / 2);
        const interval = now - lastTime;
        if (interval >= 200) {
          samples.push({ ms: Math.round(now - start), mbps: +((bytes - lastBytes) * 8 / 1000 / interval).toFixed(1) });
          lastTime = now;
          lastBytes = bytes;
          onSample([...samples]);
        }
      } catch (err) {
        if (!signal.aborted) error = err instanceof Error ? err.message : tr("内网上传测速失败");
        return;
      }
    }
  }

  await Promise.all([worker(), worker()]);
  const mbps = +(bytes * 8 / 1000 / Math.max(1, performance.now() - start)).toFixed(1);
  return { bytes, mbps, samples, error };
}
