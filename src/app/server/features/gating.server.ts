import { apiError } from '@/app/server/api-response';
import { isFeatureAnonymousRead, isFeatureEnabled } from '@/app/server/features/features.server';
import { FEATURE_DEFINITIONS, isFeatureAvailable } from '@/app/server/features/manifest';
import { CORS_HEADERS, ERROR } from '@/app/utils';

import type { FeatureKey } from '@/app/server/features/manifest';

/** 检查核心模块或独立插件是否可用且已启用。 */
export async function isFeatureActive(key: FeatureKey): Promise<boolean> {
  return isFeatureAvailable(key) && (await isFeatureEnabled(key));
}

/** 公开匿名型模块是否允许免登录访问。 */
export async function isFeaturePubliclyReadable(key: FeatureKey): Promise<boolean> {
  return (await isFeatureActive(key)) && (await isFeatureAnonymousRead(key));
}

/**
 * 统一 API 路由开关守卫：停用时返回 403，启用时返回 null 放行。
 * - `format: 'v1'` 输出 `{ error: { message, details }, requestId }`
 * - `format: 'legacy'` 输出 `{ success: false, code: 500, data: { message, feature, disabled } }`
 */
export async function requireFeatureEnabled(
  key: FeatureKey,
  options: {
    format?: 'v1' | 'legacy';
    status?: number;
    headers?: Record<string, string>;
  } = {},
): Promise<Response | null> {
  if (await isFeatureActive(key)) return null;
  const label = FEATURE_DEFINITIONS[key].label;
  const message = `${label}已停用，请在「模块与插件管理」中启用`;
  const status = options.status ?? 403;
  const headers = options.headers ?? CORS_HEADERS;

  if (options.format === 'v1') {
    return apiError(status, message, { feature: key, disabled: true }, { headers });
  }
  return ERROR({ message, feature: key, disabled: true }, { status, headers });
}
