import { toNextJsHandler } from 'better-auth/next-js';

import { auth } from '@/app/server/auth/auth.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Better Auth 处理器：`/api/auth/*`（登录、会话、登出等）。
 * 浏览器使用数据库 Session；无 Origin 的 CLI 请求必须使用 Bearer Token。
 */
export const { GET, POST } = toNextJsHandler(auth);
