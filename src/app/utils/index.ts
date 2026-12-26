export function SUCCESS(data: unknown = {}, options?: ResponseInit) {
  return Response.json(
    {
      code: 0,
      success: true,
      data,
    },
    options
  );
}

export function ERROR(data: unknown = {}, options?: ResponseInit) {
  return Response.json(
    {
      success: false,
      code: 500,
      data,
    },
    options
  );
}

export function timeout(ms: number) {
  return new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error('请求超时')), ms);
  });
}

// ===== CORS 策略（阶段二：删除全局 wildcard CORS） =====
// - public API：Access-Control-Allow-Origin: *，不允许 credentials
// - admin Session API：仅同源（不返回 ACAO 头）
// - admin Bearer API：仅显式允许的 origins（getAdminBearerCorsHeaders）
// - webhook：不提供浏览器 CORS

export const PUBLIC_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const SAME_ORIGIN_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

/** 同源管理 API（默认）：不返回 ACAO，浏览器同源请求天然可用。 */
export const ADMIN_CORS_HEADERS: Record<string, string> = SAME_ORIGIN_CORS_HEADERS;

/** Webhook：不提供浏览器 CORS（服务端到服务端调用不需要）。 */
export const WEBHOOK_CORS_HEADERS: Record<string, string> = SAME_ORIGIN_CORS_HEADERS;

/** 兼容旧名：现在是同源策略，不再通配 *。 */
export const CORS_HEADERS: Record<string, string> = SAME_ORIGIN_CORS_HEADERS;

/** admin Bearer API：仅显式允许的 origins（ADMIN_ALLOWED_ORIGINS 环境变量，逗号分隔）。 */
export function getAdminBearerCorsHeaders(origin: string | null | undefined): Record<string, string> {
  const allowed = (process.env.ADMIN_ALLOWED_ORIGINS ?? '')
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (origin && allowed.includes(origin)) {
    return { ...SAME_ORIGIN_CORS_HEADERS, 'Access-Control-Allow-Origin': origin };
  }
  return SAME_ORIGIN_CORS_HEADERS;
}
