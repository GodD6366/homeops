import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { username } from 'better-auth/plugins';

import { pocketId } from '@/app/server/auth/pocket-id.server';
import { APP_NAME } from '@/app/brand';
import {
  resolveRequestTrustedOrigin,
  resolveSessionConfig,
  shouldUseSecureAuthCookies,
} from '@/app/server/auth/config.server';
import { getDatabase, resolveDatabaseProvider } from '@/app/server/database';

import type { PrismaClient as SqlitePrismaClient } from '@/generated/sqlite';

/**
 * Better Auth 认证服务（阶段二）。
 *
 * - 用户名+密码登录（username 插件）；内部邮箱统一为 `${username}@local.invalid`。
 * - 注册入口由 setup 流程显式控制：`disableSignUp` 硬关闭，OWNER 创建后永久关闭注册。
 * - 浏览器使用数据库 Session；默认 365 天滑动有效期（上限 400 天，每 24 小时使用自动续期）且 `freshAge=0`，
 *   结合前端周期性保活，保持长期不掉登录态；可通过 `SESSION_MAX_AGE_DAYS` / `SESSION_FRESH_AGE_DAYS` 覆盖。
 * - `ADMIN_ALLOWED_ORIGINS` 指定管理员 Bearer API 允许的来源。
 */

const BETTER_AUTH_URL = process.env.BETTER_AUTH_URL?.trim() || undefined;

function resolveTrustedOrigins(): string[] {
  const origins = (process.env.ADMIN_ALLOWED_ORIGINS ?? '')
    .split(/[\s,]+/)
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0 && /^https?:\/\//.test(origin));
  if (BETTER_AUTH_URL) origins.push(BETTER_AUTH_URL);
  return [...new Set(origins)];
}

/**
 * trustedOrigins 动态解析：显式配置（BETTER_AUTH_URL / ADMIN_ALLOWED_ORIGINS）+
 * 请求自身转发来源（X-Forwarded-Host/Proto）。
 * 即“同源即信任”：经 Lucky 反代时 Origin（https://域名）与转发头一致即可通过登录 CSRF 校验。
 */
function resolveDynamicTrustedOrigins(): (string[] | ((request?: Request) => Promise<string[]>)) {
  return async (request?: Request) => {
    const origins = resolveTrustedOrigins();
    if (!request) return origins;
    const requestOrigin = resolveRequestTrustedOrigin(request);
    if (requestOrigin) origins.push(requestOrigin);
    return origins;
  };
}

export const auth = betterAuth({
  appName: APP_NAME,
  basePath: '/api/auth',
  baseURL: BETTER_AUTH_URL,
  secret: process.env.BETTER_AUTH_SECRET,
  advanced: {
    // 未配置 HTTPS 固定地址时允许 localhost / 局域网通过 HTTP 保存 Session Cookie。
    useSecureCookies: shouldUseSecureAuthCookies(BETTER_AUTH_URL),
  },
  database: prismaAdapter(
    getDatabase() as unknown as SqlitePrismaClient,
    { provider: resolveDatabaseProvider() },
  ),
  emailAndPassword: {
    enabled: true,
    // 注册由 setup 流程显式控制：无 sign-up 端点，OWNER 创建后永久关闭注册入口。
    disableSignUp: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
  },
  plugins: [
    pocketId,
    username({
      minUsernameLength: 3,
      maxUsernameLength: 30,
    }),
  ],
  session: resolveSessionConfig(),
  trustedOrigins: resolveDynamicTrustedOrigins(),
});

export { resolveSessionConfig };
