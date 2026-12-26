import { handleCORS } from '@/app/api/cors-handler';
import { apiError } from '@/app/server/api-response';
import { describeCapability, getCapabilityRegistry } from '@/app/server/capabilities';
import { resolveScopedCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import { adminOpenApi } from '@/app/server/openapi/admin';
import { publicOpenApi } from '@/app/server/openapi/public';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

const HEADERS = { ...ADMIN_CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * @swagger
 * /api/v1/admin/openapi.json:
 *   get:
 *     summary: 返回管理员机器可读接口与当前启用的工具参数
 *     tags: [Admin]
 */
export async function GET(request: Request) {
  try {
    const auth = await resolveScopedCapabilityAuth(request.headers, '*');
    if (!auth.ok) return apiError(auth.status, auth.message, null, { headers: HEADERS });
    if (!(await isFeatureEnabled('apiDocs'))) return apiError(404, '接口文档已停用', null, { headers: HEADERS });
    const available = await getCapabilityRegistry().listAvailable(auth.ctx);
    const tools = available.map(describeCapability);
    // OpenAPI 消费端需要顶层 openapi 字段，不能套业务响应外壳。
    return Response.json({
      ...adminOpenApi,
      paths: {
        ...publicOpenApi.paths,
        ...adminOpenApi.paths,
        '/api/v1/capabilities': {
          get: {
            summary: '列出当前凭据允许使用的工具',
            security: [{ adminAuth: [] }],
            responses: { 200: { description: '按权限与模块开关过滤的工具列表' } },
          },
        },
        '/api/v1/capabilities/invoke': {
          post: {
            summary: '按域名和操作名调用工具',
            security: [{ adminAuth: [] }],
            requestBody: { required: true, content: { 'application/json': { schema: {
              oneOf: tools.map(tool => ({
                title: tool.title, description: tool.description, type: 'object',
                required: ['domain', 'verb', 'params'],
                properties: { domain: { const: tool.domain }, verb: { const: tool.verb }, params: tool.inputSchema },
                'x-scope': tool.scope, 'x-confirm-required': tool.confirmRequired,
              })),
            } } } },
            responses: { 200: { description: '调用结果' }, 400: { description: '参数不合法' }, 403: { description: '权限不足' } },
          },
        },
      },
    }, { headers: HEADERS });
  } catch (error) {
    console.error('读取管理接口文档失败', error);
    return apiError(500, '读取管理接口文档失败', null, { headers: HEADERS });
  }
}

export function OPTIONS() {
  return handleCORS();
}
