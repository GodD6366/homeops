import {
  checkPermission,
  getBearerAuthContext,
  getSessionAuthContext,
  type AuthContext,
  type PermissionScope,
} from '@/app/server/auth/guard.server';

export type CapabilityAuthResult =
  | { ok: true; ctx: AuthContext }
  | { ok: false; status: 401 | 403; message: string };

export interface CapabilityAuthDeps {
  getBearerAuthContext: (headers: Headers) => Promise<AuthContext>;
  getSessionAuthContext: (headers: Headers) => Promise<AuthContext>;
}

const DEFAULT_DEPS: CapabilityAuthDeps = {
  getBearerAuthContext,
  getSessionAuthContext,
};

const BEARER_HEADER_PATTERN = /^\s*bearer(?:\s+(.*))?$/i;

/** 请求头是否显式携带了 Authorization: Bearer ...（大小写不敏感）。 */
export function hasExplicitBearerHeader(headers: Headers): boolean {
  const authorization = headers.get('authorization');
  if (!authorization) return false;
  return BEARER_HEADER_PATTERN.test(authorization);
}

function normalizeBearerHeaders(headers: Headers): Headers {
  const authorization = headers.get('authorization') ?? '';
  const match = BEARER_HEADER_PATTERN.exec(authorization);
  const token = match?.[1]?.trim() ?? '';
  const normalized = new Headers(headers);
  normalized.set('authorization', token ? `Bearer ${token}` : 'Bearer ');
  return normalized;
}

/**
 * MCP 与 Capabilities 专用鉴权解析（不改变全局 getRequestAuthContext）：
 * 1. 请求显式传了 Authorization: Bearer ... 时，严格优先且仅按该 Bearer Token 鉴权，
 *    即使同请求携带了 OWNER Session Cookie 也绝不回退或越权提升。
 * 2. 未显式传 Bearer 时，检查 Session：仅接受 OWNER Session，非 OWNER 普通 Session 返回 403 拒绝。
 * 3. 匿名请求或无效 Bearer Token 返回 401。
 */
export async function resolveCapabilityAuth(
  headers: Headers,
  deps: CapabilityAuthDeps = DEFAULT_DEPS,
): Promise<CapabilityAuthResult> {
  if (hasExplicitBearerHeader(headers)) {
    const bearerCtx = await deps.getBearerAuthContext(normalizeBearerHeaders(headers));
    if (!bearerCtx.authenticated) {
      return { ok: false, status: 401, message: '未认证：Bearer Token 无效或已过期' };
    }
    return { ok: true, ctx: bearerCtx };
  }

  const sessionCtx = await deps.getSessionAuthContext(headers);
  if (!sessionCtx.authenticated) {
    return { ok: false, status: 401, message: '未认证：请先登录 OWNER 账号或提供有效的 Bearer Token' };
  }
  if (!sessionCtx.isOwner) {
    return { ok: false, status: 403, message: '权限不足：非 OWNER 会话不可访问，请使用 OWNER 会话或有效的 Bearer Token' };
  }
  return { ok: true, ctx: sessionCtx };
}

/** 在 resolveCapabilityAuth 基础上额外校验所需 scope（用于 /api/v1/mcp/home 等端点）。 */
export async function resolveScopedCapabilityAuth(
  headers: Headers,
  required: PermissionScope | PermissionScope[],
  deps: CapabilityAuthDeps = DEFAULT_DEPS,
): Promise<CapabilityAuthResult> {
  const resolved = await resolveCapabilityAuth(headers, deps);
  if (!resolved.ok) return resolved;
  const decision = checkPermission(resolved.ctx, required);
  if (!decision.ok) {
    return { ok: false, status: decision.status, message: decision.message };
  }
  return { ok: true, ctx: decision.ctx };
}
