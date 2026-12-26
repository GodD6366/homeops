import { auth } from '@/app/server/auth/auth.server';
import { isLocalDemoRequest } from '@/app/server/auth/demo.server';
import { getRepositories } from '@/app/server/repositories';

/**
 * 可扩展的权限守卫。
 *
 * v1 只有一个 OWNER：拥有 `*` 全量权限；其余来源（API Token）
 * 通过 scopes 控制。守卫以 scopes 交集判断，方便后续按模块细分权限。
 */

export type PermissionScope = string;

export interface AuthContext {
  /** 已通过认证（有效 Session 或有效 Bearer Token）。 */
  authenticated: boolean;
  /** 认证主体类型：session | bearer | none */
  principal: 'session' | 'bearer' | 'none';
  userId: string | null;
  username: string | null;
  /** Bearer Token 身份，用于审计与来源级幂等。 */
  tokenId?: number | null;
  tokenName?: string | null;
  /** 是否为实例 OWNER（拥有全部权限）。 */
  isOwner: boolean;
  /** Bearer Token 携带的 scopes；OWNER Session 为 ['*']。 */
  scopes: PermissionScope[];
}

export type GuardDecision =
  | { ok: true; ctx: AuthContext }
  | { ok: false; status: 401 | 403; message: string };

/** 权限判定：OWNER 放行一切；否则要求 scopes 覆盖全部 required。 */
export function checkPermission(
  ctx: AuthContext,
  required: PermissionScope | PermissionScope[],
): GuardDecision {
  const requiredList = (Array.isArray(required) ? required : [required]).filter(Boolean);
  if (!ctx.authenticated) {
    return { ok: false, status: 401, message: '未认证：请先登录或提供有效的 Bearer Token' };
  }
  if (ctx.isOwner) return { ok: true, ctx };
  if (ctx.scopes.includes('*')) return { ok: true, ctx };
  const missing = requiredList.filter((scope) => !ctx.scopes.includes(scope));
  if (missing.length > 0) {
    return { ok: false, status: 403, message: `权限不足：缺少 ${missing.join(', ')}` };
  }
  return { ok: true, ctx };
}

/** 从请求头读取 Session 认证上下文（浏览器）。 */
export async function getSessionAuthContext(headers: Headers): Promise<AuthContext> {
  if (isLocalDemoRequest(headers)) {
    return {
      authenticated: true, principal: 'session', userId: 'local-demo', username: '演示用户',
      isOwner: true, scopes: ['*'],
    };
  }
  let userId: string | null = null;
  let username: string | null = null;
  try {
    const session = await auth.api.getSession({ headers });
    userId = session?.user?.id ?? null;
    username = session?.user?.username ?? null;
  } catch (error) {
    console.error('读取会话失败:', error);
  }
  return resolveOwnerContext({ authenticated: Boolean(userId), principal: 'session', userId, username, isOwner: false, scopes: [] });
}

/** 从请求头读取 Bearer Token 认证上下文（脚本/机器）。 */
export async function getBearerAuthContext(headers: Headers): Promise<AuthContext> {
  const none: AuthContext = {
    authenticated: false,
    principal: 'none',
    userId: null,
    username: null,
    tokenId: null,
    tokenName: null,
    isOwner: false,
    scopes: [],
  };
  const authorization = headers.get('authorization') ?? '';
  if (!authorization.startsWith('Bearer ')) return none;
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) return none;

  const repositories = getRepositories();
  // 前缀查找 + 哈希比对（token 只存哈希，不存明文）
  const record = await repositories.apiToken.verifyByToken(token);
  if (!record) return none;

  void repositories.apiToken.markUsed(record.id);
  return {
    authenticated: true,
    principal: 'bearer',
    userId: null,
    username: null,
    tokenId: record.id,
    tokenName: record.name,
    isOwner: false,
    scopes: record.scopes,
  };
}

async function resolveOwnerContext(ctx: AuthContext): Promise<AuthContext> {
  if (!ctx.username) return ctx;
  const owner = await getRepositories().instanceOwner.getOwner();
  if (owner && owner.username === ctx.username) {
    return { ...ctx, isOwner: true, scopes: ['*'] };
  }
  return ctx;
}

/** 请求认证上下文：Session 优先，无 Session 时回退 Bearer Token。 */
export async function getRequestAuthContext(headers: Headers): Promise<AuthContext> {
  const sessionCtx = await getSessionAuthContext(headers);
  if (sessionCtx.authenticated) return sessionCtx;
  return getBearerAuthContext(headers);
}

/** 要求具备指定 scope；返回 ctx 或 401/403 响应。 */
export async function requireScope(
  headers: Headers,
  required: PermissionScope | PermissionScope[],
): Promise<{ ok: true; ctx: AuthContext } | { ok: false; response: Response }> {
  const ctx = await getRequestAuthContext(headers);
  const decision = checkPermission(ctx, required);
  if (decision.ok) return { ok: true, ctx };
  const { apiError } = await import('@/app/server/api-response');
  return { ok: false, response: apiError(decision.status, decision.message) };
}
