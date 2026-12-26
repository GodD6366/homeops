import {
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  ResourceNotFoundError,
  Server,
  SUPPORTED_PROTOCOL_VERSIONS,
  type AuthInfo,
  type Tool,
} from '@modelcontextprotocol/server';
import { z } from 'zod';

import type { AuthContext } from '@/app/server/auth/guard.server';
import {
  capabilityToolName,
  CapabilityError,
  describeCapability,
  type CapabilityRegistry,
} from '@/app/server/capabilities/registry';
import { compactToolJsonSchema, toolDescriptionForList, toolInputSchemaForList } from '@/app/server/capabilities/tool-schema';

/** 官方 MCP 最新正式版协议修订号（由 @modelcontextprotocol/server v2 原生实现）。 */
export const MCP_PROTOCOL_VERSION = '2026-07-28' as const;

/**
 * 支持的全部 MCP 协议版本：
 * - 现代无状态信封路径（server/discover）：2026-07-28
 * - 兼容旧版握手路径（initialize）：2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05 / 2024-10-07
 */
export const MCP_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  MCP_PROTOCOL_VERSION,
  ...SUPPORTED_PROTOCOL_VERSIONS,
];

/** MCP 工具统一返回 JSON 文本（与 home widgets MCP 保持一致）。 */
export function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function ensureNoStoreResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * 为每个请求创建独立统一 MCP Server（homeops）。
 * - 协议版本：2026-07-28（server/discover + 无状态信封）并原生兼容 2025/2024 旧版 initialize。
 * - 只注册当前认证身份可见的工具（scope 交集 + feature 开关过滤）。
 * - 危险操作由 inputSchema 中的 confirm 字段在服务端强制校验。
 */
export async function createUnifiedMcpServer(
  registry: CapabilityRegistry,
  auth: AuthContext,
): Promise<Server> {
  // 高层 registerTool 会把 intersection/union schema 发布成空对象，丢失复杂参数结构。
  // 直接发布注册表的 JSON Schema，并统一经 registry.invoke 做服务端校验。
  // 压缩后仍超过 MCP_INLINE_SCHEMA_MAX_CHARS 的入参不进清单，用 homeops_describe 按需取。
  const server = new Server(
    { name: 'homeops', version: '2.0.0' },
    {
      capabilities: { tools: {}, resources: {} },
      supportedProtocolVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
      instructions: '先查询再操作。危险操作需要 confirm="CONFIRM"。首页服务卡片用 home_services_list、home_services_create、home_services_update、home_services_delete 维护，分组用 home_groups_list。这只改服务目录，不改系统凭据。新增卡片最少传 name 和 href。入参写着先 homeops_describe 的工具，先查再调。',
    },
  );
  const available = await registry.listAvailable(auth);
  const manifest = available.map(describeCapability);
  const definitions = new Map(available.map((definition) => [capabilityToolName(definition.domain, definition.verb), definition]));
  const describeSchema = z.object({ tool: z.string().min(1).max(128) });
  const resource = {
    name: 'capabilities',
    uri: 'homeops://capabilities',
    mimeType: 'application/json',
    description: '当前认证身份可见的全部 HOMEOPS 能力清单（scope 与功能开关已过滤）。',
  };

  server.setRequestHandler('tools/list', async () => {
    const tools: Tool[] = [
      ...manifest.map((entry) => {
        const published = toolInputSchemaForList(entry.inputSchema);
        return {
          name: entry.tool,
          title: entry.title,
          description: toolDescriptionForList(entry.description, published.deferred),
          inputSchema: published.inputSchema,
          annotations: { ...entry.annotations },
        };
      }),
      {
        name: 'homeops_describe',
        title: '描述 HOMEOPS 能力工具',
        description: '按工具名（如 home_services_create）返回能力的 scope、confirm 要求与输入 schema。清单里没有入参的工具，调用前先用它。',
        inputSchema: toolInputSchemaForList(compactToolJsonSchema(z.toJSONSchema(describeSchema))).inputSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
    ];
    return { tools };
  });

  server.setRequestHandler('tools/call', async ({ params }) => {
    if (params.name === 'homeops_describe') {
      const parsed = describeSchema.safeParse(params.arguments);
      if (!parsed.success) {
        return { ...textResult({ status: 400, message: '参数无效', details: parsed.error.flatten() }), isError: true };
      }
      const entry = manifest.find((item) => item.tool === parsed.data.tool);
      return textResult(
        entry
          ? { found: true, ...entry }
          : { found: false, tool: parsed.data.tool, available: manifest.map((item) => item.tool) },
      );
    }
    const definition = definitions.get(params.name);
    if (!definition) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `未知或未授权的工具：${params.name}`);
    }
    try {
      return textResult(await registry.invoke(definition.domain, definition.verb, params.arguments, auth));
    } catch (error) {
      if (error instanceof CapabilityError) {
        return {
          ...textResult({
            status: error.status,
            message: error.status >= 500 ? '能力执行失败' : error.message,
            details: error.details,
          }),
          isError: true,
        };
      }
      console.error(`MCP 工具 ${params.name} 执行失败:`, error);
      return { ...textResult({ status: 500, message: '能力执行失败' }), isError: true };
    }
  });

  server.setRequestHandler('resources/list', async () => ({ resources: [resource] }));
  server.setRequestHandler('resources/read', async ({ params }) => {
    if (params.uri !== resource.uri) {
      throw new ResourceNotFoundError(params.uri, '未知资源');
    }
    return {
      contents: [{
        uri: resource.uri,
        mimeType: 'application/json',
        text: JSON.stringify({ server: 'homeops', protocolVersion: MCP_PROTOCOL_VERSION, tools: manifest }, null, 2),
      }],
    };
  });

  return server;
}

export interface UnifiedMcpHttpHandler {
  handleRequest: (request: Request, auth: AuthContext) => Promise<Response>;
  close: () => Promise<void>;
}

/**
 * 创建基于官方 SDK v2 `createMcpHandler` 的双时代 HTTP 处理器：
 * - 2026-07-28 现代路径（PerRequestHTTPServerTransport + server/discover + subscriptions/listen）
 * - 2025/2024 旧版无状态兼容路径（legacy: 'stateless'）
 *
 * 通过 WeakMap<AuthInfo, AuthContext> 按请求透传服务端已验权的 AuthContext，
 * 不在 AuthInfo.token 中传递明文凭据，且不受内部 request.clone() 影响。
 */
export function createUnifiedMcpHttpHandler(registry: CapabilityRegistry): UnifiedMcpHttpHandler {
  const authByInfo = new WeakMap<AuthInfo, AuthContext>();
  const handler = createMcpHandler(
    async ({ authInfo }) => {
      const auth = authInfo ? authByInfo.get(authInfo) : undefined;
      if (!auth || !auth.authenticated) {
        throw new Error('MCP 请求缺少有效认证上下文');
      }
      return createUnifiedMcpServer(registry, auth);
    },
    {
      legacy: 'stateless',
      responseMode: 'auto',
      onerror: (error) => {
        console.error('统一 MCP 协议处理异常:', error.message);
      },
    },
  );

  return {
    async handleRequest(request: Request, auth: AuthContext): Promise<Response> {
      const clientId = auth.principal === 'session'
        ? `session:${auth.username ?? auth.userId ?? 'owner'}`
        : `token:${auth.tokenId ?? 'bearer'}`;
      const authInfo: AuthInfo = {
        token: auth.principal,
        clientId,
        scopes: [...auth.scopes],
      };
      authByInfo.set(authInfo, auth);
      const response = await handler.fetch(request, { authInfo });
      return ensureNoStoreResponse(response);
    },
    close: () => handler.close(),
  };
}
