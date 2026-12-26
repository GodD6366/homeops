/**
 * 单进程内存限流（PLAN 阶段四）：默认每 IP 60 次/分钟。
 * 只信任 `TRUSTED_PROXY_CIDRS` 中代理提供的客户端 IP（X-Forwarded-For）。
 */

export interface RateLimitConfig {
  limit: number;
  windowMs: number;
}

export const DEFAULT_RATE_LIMIT: RateLimitConfig = { limit: 60, windowMs: 60_000 };

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

/** 每次读取：可信代理可在系统配置页修改（数据库覆盖环境变量），无需重启。 */
function getTrustedProxyCidrs(): string[] {
  return (process.env.TRUSTED_PROXY_CIDRS ?? '')
    .split(/[\s,]+/)
    .map((cidr) => cidr.trim())
    .filter(Boolean);
}

function ipv4ToNumber(value: string): number {
  return value.split('.').reduce((result, octet) => (result * 256) + Number(octet), 0) >>> 0;
}

function ipInCidr(ip: string, cidr: string): boolean {
  const [network, prefixRaw] = cidr.split('/');
  const prefix = Number(prefixRaw ?? 32);
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(network)) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4ToNumber(ip) & mask) === (ipv4ToNumber(network) & mask);
}

/** 解析客户端 IP：仅信任 TRUSTED_PROXY_CIDRS 中代理提供的 X-Forwarded-For。 */
export function resolveClientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  const realIp = request.headers.get('x-real-ip');
  const socketIp = (request as Request & { socket?: { remoteAddress?: string } }).socket?.remoteAddress;
  const directIp = (realIp ?? socketIp ?? '').split(',')[0].trim();

  const trustedProxies = getTrustedProxyCidrs();
  if (xff && directIp && trustedProxies.length > 0) {
    const trusted = trustedProxies.some((cidr) => ipInCidr(directIp, cidr));
    if (trusted) return xff.split(',')[0].trim();
  }
  return directIp || 'unknown';
}

/** 内存限流；超限返回剩余等待秒数（-1 表示放行）。 */
export function consumeRateLimit(
  ip: string,
  config: RateLimitConfig = DEFAULT_RATE_LIMIT,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const bucket = buckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(ip, { count: 1, resetAt: now + config.windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (bucket.count >= config.limit) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  bucket.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

/** 定期清理过期桶（由 instrumentation 注册）。 */
export function pruneRateLimitBuckets(): void {
  const now = Date.now();
  for (const [ip, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(ip);
  }
}
