import { apiError } from '@/app/server/api-response';
import { resolveScopedCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';

import type { AuthContext, PermissionScope } from '@/app/server/auth/guard.server';

type Access = { ok: true; ctx: AuthContext } | { ok: false; response: Response };

/** 关闭 NetDash 后，旧书签和已发出的令牌也不能再调用设备接口。 */
export async function requireNetDashScope(headers: Headers, required: PermissionScope | PermissionScope[]): Promise<Access> {
  // 显式携带 Token 时不回退到浏览器管理员会话。
  const decision = await resolveScopedCapabilityAuth(headers, required);
  if (!decision.ok) return { ok: false, response: apiError(decision.status, decision.message) };
  if (!(await isFeatureEnabled('netdash'))) {
    return { ok: false, response: apiError(403, 'NetDash 已停用') };
  }
  return decision;
}

/** 含终端流量明细的旧网页接口只允许管理员会话。 */
export async function requireNetDashSession(headers: Headers): Promise<Access> {
  if (headers.has('authorization')) {
    return { ok: false, response: apiError(403, '仅允许管理员会话') };
  }
  return requireNetDashScope(headers, 'netdash:read');
}
