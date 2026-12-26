const DAY_SECONDS = 24 * 60 * 60;
/**
 * Better Auth 底层（better-call）与 RFC 6265bis 强制限制 Cookie Max-Age 不得超过 400 天
 * （34,560,000 秒）；超过上限会导致 setSignedCookie 直接抛出 500 异常、登录彻底失败。
 * 默认使用 365 天（保留 35 天安全余量），配合 24 小时滑动续期与客户端保活即可长期保持登录态。
 */
const DEFAULT_SESSION_MAX_AGE_DAYS = 365;
const MAX_SESSION_MAX_AGE_DAYS = 400;
const DEFAULT_SESSION_FRESH_AGE_DAYS = 0;

function parsePositiveInt(value: string | undefined, fallback: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

/**
 * 浏览器登录 Session 策略：默认 365 天（上限 400 天，符合浏览器/better-call Cookie Max-Age 限制）
 * + 24 小时滑动续期，并关闭敏感操作二次登录有效期限制（freshAge=0），确保不丢登录态；
 * 如需显式调整，仍可通过 `SESSION_MAX_AGE_DAYS`（最大 400）/ `SESSION_FRESH_AGE_DAYS` 覆盖。
 */
export function resolveSessionConfig(env: NodeJS.ProcessEnv = process.env) {
  const maxAgeDays = parsePositiveInt(
    env.SESSION_MAX_AGE_DAYS,
    DEFAULT_SESSION_MAX_AGE_DAYS,
    MAX_SESSION_MAX_AGE_DAYS,
  );
  const freshAgeDays = parseNonNegativeInt(env.SESSION_FRESH_AGE_DAYS, DEFAULT_SESSION_FRESH_AGE_DAYS);
  return {
    expiresIn: maxAgeDays * DAY_SECONDS,
    updateAge: DAY_SECONDS,
    freshAge: freshAgeDays * DAY_SECONDS,
  };
}

/**
 * 根据站点地址决定 Session Cookie 是否强制 HTTPS。
 *
 * 未配置固定站点地址时，实例需要同时支持 localhost 与局域网 HTTP 访问，
 * 因此不能沿用 Better Auth 在 production 下默认开启 Secure Cookie 的行为。
 */
export function shouldUseSecureAuthCookies(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  try {
    return new URL(baseUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function firstHeaderValue(value: string | null): string | null {
  const first = value?.split(',')[0]?.trim();
  return first || null;
}

/**
 * 从请求中解析同源地址，兼容直接访问与可信反向代理。
 * Origin 只有在 Host 一致时才会被采用，避免扩大 CSRF 信任边界。
 */
export function resolveRequestTrustedOrigin(request: Request): string | null {
  const host = firstHeaderValue(request.headers.get('x-forwarded-host'))
    ?? firstHeaderValue(request.headers.get('host'));
  if (!host) return null;

  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host === host) return parsedOrigin.origin;
    } catch {
      // 非法 Origin 交由 Better Auth 拒绝。
    }
  }

  const forwardedProto = firstHeaderValue(request.headers.get('x-forwarded-proto'));
  let protocol = forwardedProto;
  if (protocol !== 'http' && protocol !== 'https') {
    try {
      protocol = new URL(request.url).protocol.replace(/:$/, '');
    } catch {
      return null;
    }
  }
  if (protocol !== 'http' && protocol !== 'https') return null;

  try {
    return new URL(`${protocol}://${host}`).origin;
  } catch {
    return null;
  }
}
