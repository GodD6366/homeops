/**
 * CORS 预检处理（阶段二）。
 * 不再返回通配 `Access-Control-Allow-Origin`：
 * - 同源请求从不发送预检，返回空 204 即可；
 * - 跨源预检只对显式允许的来源放行（由具体路由按策略设置响应头）。
 */
export function handleCORS(): Response {
  return new Response(null, { status: 204 });
}
