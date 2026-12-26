import { APP_NAME } from '@/app/brand';

/**
 * 公开 OpenAPI 规范：匿名可访问的 /api/v1/public/*、/api/health/*、
 * 供 GET /api/v1/public/openapi.json 机器消费；已认证能力与按权限工具 schema 见 /api/v1/capabilities 与 /api/v1/mcp。
 */
export const publicOpenApi = {
  openapi: '3.1.0',
  info: {
    title: `${APP_NAME} Public API`,
    version: '2.0.0',
    description: '公开接口机器契约（匿名可访问）。已认证能力与按 Token scope 过滤的工具 schema 见 GET /api/v1/capabilities 与 MCP 端点 /api/v1/mcp。',
  },
  paths: {
    '/api/v1/public/ai-usage': {
      get: {
        summary: 'AI 用量监控（公开 DTO）',
        description: '已监控账号与 Key 的用量、费用与配额窗口。accounts[].poolId / poolName 是车辆所属共享池，未加入时为 null；同一共享池内的车可以互相借车。不含管理凭据、逐 Key 策略和操作记录。',
        tags: ['public'],
        parameters: [
          { name: 'account', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: '只返回指定的已配置账号及其分组 Key；OPS 仍为全局口径' },
        ],
        responses: {
          200: { description: '成功', content: { 'application/json': { schema: { type: 'object' } } } },
          400: { description: 'account 不是正整数' },
          404: { description: '模块未开放匿名只读，或账号未配置' },
          429: { description: '限流' },
        },
      },
    },
    '/api/v1/public/ai-usage/analysis': {
      get: {
        summary: 'AI 用量分析（公开 DTO）',
        description: '用量分析数据（按天 49 天 = 7 周）：全部汇总趋势、模型分布与每个监控 Key 的个人趋势（请求次数、Tokens、费用）。仅匿名只读开启时可用。',
        tags: ['public'],
        parameters: [
          { name: 'account', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: '只返回指定账号的 Key 趋势；汇总由该账号 Key 合成' },
        ],
        responses: {
          200: { description: '成功', content: { 'application/json': { schema: { type: 'object' } } } },
          400: { description: 'account 不是正整数' },
          404: { description: '模块未开放匿名只读，或账号未配置' },
          429: { description: '限流' },
        },
      },
    },
    '/api/health/live': {
      get: { summary: '存活探针', tags: ['health'], responses: { 200: { description: 'ok' } } },
    },
    '/api/health': {
      get: {
        summary: '公开健康检查（应用与数据库）',
        tags: ['health'],
        responses: { 200: { description: 'ok' }, 503: { description: '服务未就绪' } },
      },
      head: {
        summary: '公开健康检查（HEAD）',
        tags: ['health'],
        responses: { 200: { description: 'ok' }, 503: { description: '服务未就绪' } },
      },
    },
    '/api/health/ready': {
      get: {
        summary: '就绪探针（数据库）',
        tags: ['health'],
        responses: { 200: { description: 'ready' }, 503: { description: '数据库不可用' } },
      },
    },
  },
  components: {
    schemas: {
      SuccessResponse: {
        type: 'object',
        properties: {
          code: { type: 'number', example: 0 },
          msg: { type: 'string', example: 'success' },
        },
      },
      ErrorResponse: {
        type: 'object',
        properties: {
          code: { type: 'number', example: -1 },
          msg: { type: 'string', example: '错误信息' },
        },
      },
    },
  },
} as const;
