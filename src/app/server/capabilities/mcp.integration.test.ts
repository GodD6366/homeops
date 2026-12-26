import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { POST as capabilitiesInvokePost } from '@/app/api/v1/capabilities/invoke/route';
import { GET as capabilitiesGet } from '@/app/api/v1/capabilities/route';
import { POST as homeMcpPost } from '@/app/api/v1/mcp/home/route';
import { POST as unifiedMcpPost } from '@/app/api/v1/mcp/route';
import type { AuthContext } from '@/app/server/auth/guard.server';
import { CapabilityError, CapabilityRegistry, getCapabilityRegistry } from '@/app/server/capabilities';
import {
  resolveCapabilityAuth,
  resolveScopedCapabilityAuth,
  type CapabilityAuthDeps,
} from '@/app/server/capabilities/auth.server';
import {
  createUnifiedMcpHttpHandler,
  createUnifiedMcpServer,
  MCP_PROTOCOL_VERSION,
} from '@/app/server/capabilities/mcp.server';
import { createHomeWidgetsMcpHttpHandler } from '@/app/server/home-widgets/mcp.server';

function contentText(content: ReadonlyArray<{ type: string; text?: string }> | undefined): string {
  return String(content?.find((item) => item.type === 'text')?.text ?? '');
}

function resourceText(contents: ReadonlyArray<{ text?: string }>): string {
  return String(contents.find((item) => typeof item.text === 'string')?.text ?? '');
}

function homeReadAuth(): AuthContext {
  return {
    authenticated: true,
    principal: 'bearer',
    userId: null,
    username: null,
    tokenId: 1,
    tokenName: 'home-read-token',
    isOwner: false,
    scopes: ['home:widgets:read'],
  };
}

function ownerSessionAuth(): AuthContext {
  return {
    authenticated: true,
    principal: 'session',
    userId: 'owner-1',
    username: 'owner',
    isOwner: true,
    scopes: ['*'],
  };
}

function regularSessionAuth(): AuthContext {
  return {
    authenticated: true,
    principal: 'session',
    userId: 'user-2',
    username: 'guest',
    isOwner: false,
    scopes: [],
  };
}

function unauthenticatedCtx(): AuthContext {
  return {
    authenticated: false,
    principal: 'none',
    userId: null,
    username: null,
    tokenId: null,
    tokenName: null,
    isOwner: false,
    scopes: [],
  };
}

async function startFetchServer(
  handler: (request: Request) => Promise<Response>,
): Promise<{ url: URL; close: () => Promise<void> }> {
  const http: HttpServer = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    const webRequest = new Request(`http://127.0.0.1${request.url ?? '/mcp'}`, {
      method: request.method,
      headers,
      ...(['GET', 'HEAD'].includes(request.method ?? '') ? {} : { body: Buffer.concat(chunks) }),
    });
    const result = await handler(webRequest);
    const outHeaders: Record<string, string> = {};
    result.headers.forEach((value, key) => {
      outHeaders[key] = value;
    });
    response.writeHead(result.status, outHeaders);
    response.end(Buffer.from(await result.arrayBuffer()));
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();
  assert.ok(address && typeof address !== 'string');
  return {
    url: new URL(`http://127.0.0.1:${address.port}/mcp`),
    close: async () => {
      http.closeAllConnections();
      await new Promise<void>((resolve, reject) => http.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

function parseJsonOrSsePayload(raw: string, contentType: string | null): Record<string, unknown> {
  if (contentType?.includes('text/event-stream')) {
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith('data: '));
    assert.ok(dataLine, `SSE 响应缺少 data 行: ${raw}`);
    return JSON.parse(dataLine.slice('data: '.length)) as Record<string, unknown>;
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

test('统一 MCP（2026-07-28 HTTP）：discover/listTools/callTool/readResource 全链路（最小 scope，无数据库依赖）', async () => {
  const mcpHandler = createUnifiedMcpHttpHandler(getCapabilityRegistry());
  const httpServer = await startFetchServer((request) => mcpHandler.handleRequest(request, homeReadAuth()));
  const client = new Client(
    { name: 'homeops-test', version: '2.0.0' },
    { versionNegotiation: { mode: 'auto' } },
  );
  await client.connect(new StreamableHTTPClientTransport(httpServer.url));

  try {
    assert.equal(client.getProtocolEra(), 'modern');
    assert.equal(client.getNegotiatedProtocolVersion(), MCP_PROTOCOL_VERSION);
    assert.deepEqual(client.getDiscoverResult()?.supportedVersions, [MCP_PROTOCOL_VERSION]);

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name).sort();
    assert.ok(names.includes('home_widgets_list'));
    assert.ok(names.includes('home_services_list'));
    assert.ok(names.includes('homeops_describe'));
    assert.ok(!names.includes('home_services_create'), '无 home:services:write scope 不应暴露写工具');
    assert.ok(!names.includes('netdash_dashboard'), '无 netdash:read scope 不应暴露网络工具');

    const manifest = tools.find((tool) => tool.name === 'home_widgets_list');
    assert.ok(manifest);
    assert.equal(manifest.annotations?.readOnlyHint, true);

    const listed = await client.callTool({ name: 'home_widgets_list', arguments: {} });
    assert.ok(!listed.isError, 'home_widgets_list 不应报错');
    const listedData = JSON.parse(contentText(listed.content as Array<{ type: string; text?: string }>));
    assert.ok(Array.isArray(listedData.widgets));

    const described = await client.callTool({ name: 'homeops_describe', arguments: { tool: 'home_widgets_list' } });
    assert.ok(!described.isError);
    const describedData = JSON.parse(contentText(described.content as Array<{ type: string; text?: string }>));
    assert.equal(describedData.found, true);
    assert.equal(describedData.scope, 'home:widgets:read');

    const resources = await client.readResource({ uri: 'homeops://capabilities' });
    assert.ok(resources.contents.length > 0);
    const resourceData = JSON.parse(resourceText(resources.contents as Array<{ text?: string }>));
    assert.equal(resourceData.protocolVersion, MCP_PROTOCOL_VERSION);
    assert.ok(Array.isArray(resourceData.tools));
    assert.ok(resourceData.tools.every((item: { scope: string }) => item.scope === 'home:widgets:read'));
  } finally {
    await client.close();
    await mcpHandler.close();
    await httpServer.close();
  }
});

test('服务目录 MCP（2026-07-28 + InMemory）：按需描述大 schema，confirm 与参数校验在服务端生效', async () => {
  const scopedAuth: AuthContext = {
    ...homeReadAuth(),
    scopes: ['home:widgets:read', 'home:services:write'],
  };
  const mcpHandler = createUnifiedMcpHttpHandler(getCapabilityRegistry());
  const httpServer = await startFetchServer((request) => mcpHandler.handleRequest(request, scopedAuth));
  const client = new Client(
    { name: 'services-test', version: '2.0.0' },
    { versionNegotiation: { mode: { pin: MCP_PROTOCOL_VERSION } } },
  );
  await client.connect(new StreamableHTTPClientTransport(httpServer.url));

  const memServer = await createUnifiedMcpServer(getCapabilityRegistry(), scopedAuth);
  const [memClientTransport, memServerTransport] = InMemoryTransport.createLinkedPair();
  await memServer.connect(memServerTransport);
  const memClient = new Client({ name: 'services-mem-test', version: '1.0.0' });
  await memClient.connect(memClientTransport);

  try {
    assert.equal(client.getNegotiatedProtocolVersion(), MCP_PROTOCOL_VERSION);
    const { tools } = await client.listTools();
    for (const name of ['home_widgets_list', 'home_services_list', 'home_services_create', 'home_services_update', 'home_services_delete']) {
      assert.ok(tools.some((tool) => tool.name === name), name);
    }
    const create = tools.find((tool) => tool.name === 'home_services_create');
    assert.equal(create?.inputSchema.type, 'object');
    assert.equal(JSON.stringify(create?.inputSchema).includes('"additionalProperties":true'), true);
    assert.equal(create?.description?.includes('homeops_describe'), true);
    assert.ok(tools.every((tool) => !JSON.stringify(tool.inputSchema).includes('"$schema"')));

    const described = await client.callTool({ name: 'homeops_describe', arguments: { tool: 'home_services_create' } });
    assert.ok(!described.isError);
    const describedData = JSON.parse(contentText(described.content as Array<{ type: string; text?: string }>));
    assert.equal(describedData.found, true);
    for (const field of ['name', 'href']) {
      assert.ok(JSON.stringify(describedData.inputSchema).includes(`"${field}"`), `首页服务创建 schema 必须包含 ${field}`);
    }
    for (const [name, args] of [
      ['home_services_delete', { id: 'missing' }],
      ['home_services_delete', { id: 'missing', confirm: 'BOGUS' }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, true);
      assert.equal(JSON.parse(contentText(result.content as Array<{ type: string; text?: string }>)).status, 400);
    }
    await assert.rejects(client.callTool({ name: 'security_tokens_list', arguments: {} }), /未知或未授权/);
    assert.ok((await memClient.listTools()).tools.some((tool) => tool.name === 'home_services_create'));
  } finally {
    await client.close();
    await memClient.close();
    await memServer.close();
    await mcpHandler.close();
    await httpServer.close();
  }
});

test('在线 MCP HTTP：2026-07-28 auto/pin/raw-discover 与旧版 2025/2024 握手兼容，拒绝未知版本且不伪报', async () => {
  const registry = new CapabilityRegistry().register({
    domain: 'test',
    verb: 'echo',
    title: 'Echo',
    description: 'HTTP transport test',
    scope: 'home:widgets:read',
    inputSchema: z.object({ value: z.string().default('default') }).and(z.object({ fail: z.boolean().optional() })),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { value, fail } = params as { value: string; fail?: boolean };
      if (fail) throw new CapabilityError(409, '状态冲突');
      return { value };
    },
  });
  const mcpHandler = createUnifiedMcpHttpHandler(registry);
  const httpServer = await startFetchServer((request) => mcpHandler.handleRequest(request, homeReadAuth()));

  const modernClient = new Client(
    { name: 'http-modern-test', version: '2.0.0' },
    { versionNegotiation: { mode: 'auto' } },
  );
  const pinnedClient = new Client(
    { name: 'http-pinned-test', version: '2.0.0' },
    { versionNegotiation: { mode: { pin: MCP_PROTOCOL_VERSION } } },
  );
  const legacyClient = new Client(
    { name: 'http-legacy-test', version: '1.0.0' },
    { versionNegotiation: { mode: 'legacy' } },
  );

  try {
    // 1. 官方 v2 Client auto 协商 -> 命中 2026-07-28
    await modernClient.connect(new StreamableHTTPClientTransport(httpServer.url));
    assert.equal(modernClient.getProtocolEra(), 'modern');
    assert.equal(modernClient.getNegotiatedProtocolVersion(), MCP_PROTOCOL_VERSION);
    assert.deepEqual(modernClient.getDiscoverResult()?.supportedVersions, [MCP_PROTOCOL_VERSION]);
    assert.ok((await modernClient.listTools()).tools.some((tool) => tool.name === 'test_echo'));
    const modernResult = await modernClient.callTool({ name: 'test_echo', arguments: {} });
    assert.deepEqual(JSON.parse(contentText(modernResult.content as Array<{ type: string; text?: string }>)), { value: 'default' });
    const modernFailed = await modernClient.callTool({ name: 'test_echo', arguments: { fail: true } });
    assert.equal(modernFailed.isError, true);
    assert.equal(JSON.parse(contentText(modernFailed.content as Array<{ type: string; text?: string }>)).status, 409);

    // 2. 官方 v2 Client pin 2026-07-28
    await pinnedClient.connect(new StreamableHTTPClientTransport(httpServer.url));
    assert.equal(pinnedClient.getProtocolEra(), 'modern');
    assert.equal(pinnedClient.getNegotiatedProtocolVersion(), MCP_PROTOCOL_VERSION);
    const pinnedResult = await pinnedClient.callTool({ name: 'test_echo', arguments: { value: 'pinned' } });
    assert.deepEqual(JSON.parse(contentText(pinnedResult.content as Array<{ type: string; text?: string }>)), { value: 'pinned' });

    // 3. 原始 HTTP 2026-07-28 server/discover（与 /agent 页验证命令一致）
    const rawDiscoverRes = await fetch(httpServer.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
    assert.equal(rawDiscoverRes.status, 200);
    assert.equal(rawDiscoverRes.headers.get('cache-control'), 'no-store');
    const rawDiscoverBody = (await rawDiscoverRes.json()) as {
      result?: { supportedVersions?: string[]; capabilities?: Record<string, unknown> };
    };
    assert.deepEqual(rawDiscoverBody.result?.supportedVersions, [MCP_PROTOCOL_VERSION]);
    assert.ok(rawDiscoverBody.result?.capabilities?.tools);

    // 4. 官方 Client legacy 模式 -> 保持 2025-11-25 握手，绝不向旧握手伪报 2026-07-28
    await legacyClient.connect(new StreamableHTTPClientTransport(httpServer.url));
    assert.equal(legacyClient.getProtocolEra(), 'legacy');
    assert.equal(legacyClient.getNegotiatedProtocolVersion(), '2025-11-25');
    assert.ok((await legacyClient.listTools()).tools.some((tool) => tool.name === 'test_echo'));
    const legacyResult = await legacyClient.callTool({ name: 'test_echo', arguments: { value: 'legacy' } });
    assert.deepEqual(JSON.parse(contentText(legacyResult.content as Array<{ type: string; text?: string }>)), { value: 'legacy' });

    // 5. 原始旧版 2024-11-05 initialize 兼容校验
    const legacy2024Res = await fetch(httpServer.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'legacy-2024-probe', version: '1.0.0' },
        },
      }),
    });
    assert.equal(legacy2024Res.status, 200);
    assert.equal(legacy2024Res.headers.get('cache-control'), 'no-store');
    const legacy2024Body = parseJsonOrSsePayload(await legacy2024Res.text(), legacy2024Res.headers.get('content-type'));
    assert.equal((legacy2024Body.result as { protocolVersion?: string })?.protocolVersion, '2024-11-05');

    // 6. 现代路径传入未支持的版本号 -> 返回标准 -32022 UnsupportedProtocolVersion，列出真实支持版本
    const unsupportedRes = await fetch(httpServer.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': '2099-01-01',
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 12,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2099-01-01',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
    assert.equal(unsupportedRes.status, 400);
    const unsupportedBody = (await unsupportedRes.json()) as {
      error?: { code?: number; data?: { supported?: string[] } };
    };
    assert.equal(unsupportedBody.error?.code, -32022);
    assert.deepEqual(unsupportedBody.error?.data?.supported, [MCP_PROTOCOL_VERSION]);
  } finally {
    await modernClient.close();
    await pinnedClient.close();
    await legacyClient.close();
    await mcpHandler.close();
    await httpServer.close();
  }
});

test('MCP 与 Capabilities 专用鉴权：显式 Bearer 优先且不可借 OWNER Session 越权，非 OWNER Session 拒绝', async () => {
  const validBearer = homeReadAuth();
  const depsWithOwnerAndBearer: CapabilityAuthDeps = {
    getBearerAuthContext: async (headers) => {
      const value = headers.get('authorization');
      return value === 'Bearer mst_valid_narrow' ? validBearer : unauthenticatedCtx();
    },
    getSessionAuthContext: async () => ownerSessionAuth(),
  };

  // 1. 显式传低权限 Bearer + OWNER Session -> 必须按 Bearer 权限，不可越权成 OWNER
  const narrowWins = await resolveCapabilityAuth(
    new Headers({ authorization: 'Bearer mst_valid_narrow', cookie: 'better-auth.session_token=owner' }),
    depsWithOwnerAndBearer,
  );
  assert.equal(narrowWins.ok, true);
  if (narrowWins.ok) {
    assert.equal(narrowWins.ctx.principal, 'bearer');
    assert.equal(narrowWins.ctx.isOwner, false);
    assert.deepEqual(narrowWins.ctx.scopes, ['home:widgets:read']);
  }

  // 2. 小写 bearer 前缀同样按 Bearer 优先
  const lowerBearer = await resolveCapabilityAuth(
    new Headers({ authorization: 'bearer mst_valid_narrow', cookie: 'better-auth.session_token=owner' }),
    depsWithOwnerAndBearer,
  );
  assert.equal(lowerBearer.ok, true);
  if (lowerBearer.ok) {
    assert.equal(lowerBearer.ctx.principal, 'bearer');
    assert.equal(lowerBearer.ctx.isOwner, false);
  }

  // 3. 显式传无效/空 Bearer + OWNER Session -> 必须 401，绝不回退到 OWNER Session
  for (const authHeader of ['Bearer mst_invalid', 'Bearer ', 'Bearer']) {
    const rejected = await resolveCapabilityAuth(
      new Headers({ authorization: authHeader, cookie: 'better-auth.session_token=owner' }),
      depsWithOwnerAndBearer,
    );
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.status, 401);
  }

  // 4. 无 Bearer 时，OWNER Session 放行
  const ownerAllowed = await resolveCapabilityAuth(
    new Headers({ cookie: 'better-auth.session_token=owner' }),
    depsWithOwnerAndBearer,
  );
  assert.equal(ownerAllowed.ok, true);
  if (ownerAllowed.ok) {
    assert.equal(ownerAllowed.ctx.principal, 'session');
    assert.equal(ownerAllowed.ctx.isOwner, true);
  }

  // 5. 无 Bearer 时，非 OWNER 普通 Session 必须拒绝（403）
  const regularSessionDeps: CapabilityAuthDeps = {
    getBearerAuthContext: async () => unauthenticatedCtx(),
    getSessionAuthContext: async () => regularSessionAuth(),
  };
  const regularRejected = await resolveCapabilityAuth(
    new Headers({ cookie: 'better-auth.session_token=guest' }),
    regularSessionDeps,
  );
  assert.equal(regularRejected.ok, false);
  if (!regularRejected.ok) assert.equal(regularRejected.status, 403);

  // 6. 匿名请求返回 401
  const anonDeps: CapabilityAuthDeps = {
    getBearerAuthContext: async () => unauthenticatedCtx(),
    getSessionAuthContext: async () => unauthenticatedCtx(),
  };
  const anonRejected = await resolveCapabilityAuth(new Headers(), anonDeps);
  assert.equal(anonRejected.ok, false);
  if (!anonRejected.ok) assert.equal(anonRejected.status, 401);

  // 7. 带 scope 守卫（/api/v1/mcp/home）：传缺 scope 的 Bearer + OWNER Session -> 403 拒绝，不可借 OWNER 越权
  const scopedDeps: CapabilityAuthDeps = {
    getBearerAuthContext: async () => ({ ...validBearer, scopes: ['aiUsage:read'] }),
    getSessionAuthContext: async () => ownerSessionAuth(),
  };
  const homeDenied = await resolveScopedCapabilityAuth(
    new Headers({ authorization: 'Bearer mst_ai_only', cookie: 'better-auth.session_token=owner' }),
    'home:widgets:read',
    scopedDeps,
  );
  assert.equal(homeDenied.ok, false);
  if (!homeDenied.ok) assert.equal(homeDenied.status, 403);
});

test('统一 MCP、首页 Widget MCP 与 Capabilities 路由匿名拒绝：未认证请求返回 401', async () => {
  const mcpRes = await unifiedMcpPost(
    new Request('http://localhost/api/v1/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
        'Mcp-Method': 'server/discover',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    }),
  );
  assert.equal(mcpRes.status, 401);

  const homeMcpRes = await homeMcpPost(
    new Request('http://localhost/api/v1/mcp/home', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
  );
  assert.equal(homeMcpRes.status, 401);

  const capRes = await capabilitiesGet(new Request('http://localhost/api/v1/capabilities'));
  assert.equal(capRes.status, 401);

  const invokeRes = await capabilitiesInvokePost(
    new Request('http://localhost/api/v1/capabilities/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: 'home', verb: 'widgets_list', params: {} }),
    }),
  );
  assert.equal(invokeRes.status, 401);
});

test('首页 Widget MCP：支持 2026-07-28 与 legacy 客户端双时代发现与调用', async () => {
  const handler = createHomeWidgetsMcpHttpHandler();
  const httpServer = await startFetchServer((request) => handler.fetch(request));

  const modernClient = new Client(
    { name: 'home-modern-test', version: '2.0.0' },
    { versionNegotiation: { mode: { pin: MCP_PROTOCOL_VERSION } } },
  );
  const legacyClient = new Client(
    { name: 'home-legacy-test', version: '1.0.0' },
    { versionNegotiation: { mode: 'legacy' } },
  );

  try {
    await modernClient.connect(new StreamableHTTPClientTransport(httpServer.url));
    assert.equal(modernClient.getProtocolEra(), 'modern');
    assert.equal(modernClient.getNegotiatedProtocolVersion(), MCP_PROTOCOL_VERSION);
    const modernTools = (await modernClient.listTools()).tools.map((tool) => tool.name);
    assert.ok(modernTools.includes('home_widgets.list'));
    const modernCall = await modernClient.callTool({ name: 'home_widgets.list', arguments: {} });
    assert.ok(!modernCall.isError);
    const modernWidgets = JSON.parse(contentText(modernCall.content as Array<{ type: string; text?: string }>));
    assert.ok(Array.isArray(modernWidgets.widgets));

    await legacyClient.connect(new StreamableHTTPClientTransport(httpServer.url));
    assert.equal(legacyClient.getProtocolEra(), 'legacy');
    assert.equal(legacyClient.getNegotiatedProtocolVersion(), '2025-11-25');
    const legacyCall = await legacyClient.callTool({ name: 'home_widgets.list', arguments: {} });
    assert.ok(!legacyCall.isError);
  } finally {
    await modernClient.close();
    await legacyClient.close();
    await handler.close();
    await httpServer.close();
  }
});
