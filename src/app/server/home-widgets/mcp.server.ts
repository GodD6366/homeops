import { createMcpHandler, McpServer, type McpHttpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { MCP_SUPPORTED_PROTOCOL_VERSIONS } from '@/app/server/capabilities/mcp.server';
import { getHomeServices } from '@/app/server/home-services.server';
import {
  getHomeWidgetManifest,
  HOME_WIDGET_IDS,
  testHomeWidget,
} from '@/app/server/home-widgets/registry';
import type { HomeWidgetId } from '@/app/types/home-service.type';

const widgetIdSchema = z.string().refine(
  (value): value is HomeWidgetId => HOME_WIDGET_IDS.has(value as HomeWidgetId),
  '未知首页 Widget ID',
);

const widgetInputSchema = z.object({ id: widgetIdSchema });

function textResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

/** 为每个无状态 HTTP 请求创建独立 MCP Server，避免跨请求共享 transport 状态。 */
export function createHomeWidgetsMcpServer(): McpServer {
  const server = new McpServer(
    { name: 'homeops-home-widgets', version: '2.0.0' },
    { supportedProtocolVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS] },
  );

  server.registerResource(
    'home-widget-manifest',
    'homeops://home/widgets',
    { mimeType: 'application/json', description: '首页数据 Widget 模块清单与 Agent 扩展约定。' },
    async () => ({
      contents: [{ uri: 'homeops://home/widgets', mimeType: 'application/json', text: JSON.stringify(getHomeWidgetManifest()) }],
    }),
  );

  server.registerTool('home_widgets.list', {
    title: '列出首页 Widget 模块',
    description: '返回所有已注册的数据 Widget 及其非秘密元数据。',
  }, async () => textResult({ widgets: getHomeWidgetManifest() }));

  server.registerTool('home_widgets.describe', {
    title: '描述首页 Widget 模块',
    description: '读取指定 Widget 的配置键、敏感字段和迭代约束。',
    inputSchema: widgetInputSchema,
  }, async ({ id }) => textResult({ widget: getHomeWidgetManifest(id)[0] }));

  server.registerTool('home_widgets.test', {
    title: '测试首页 Widget 模块',
    description: '执行一次只读数据抓取并返回脱敏后的首页展示结果。',
    inputSchema: widgetInputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  }, async ({ id }) => textResult({ widget: await testHomeWidget(id), testedAt: Date.now() }));

  server.registerTool('home_services.list', {
    title: '列出首页服务卡片',
    description: '返回首页服务卡片及其 Widget 绑定关系。',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => textResult({ services: await getHomeServices() }));

  return server;
}

/** 首页 Widget MCP 双时代 HTTP 处理器（2026-07-28 + 2025/2024 旧版无状态兼容）。 */
export function createHomeWidgetsMcpHttpHandler(): McpHttpHandler {
  return createMcpHandler(() => createHomeWidgetsMcpServer(), {
    legacy: 'stateless',
    responseMode: 'auto',
    onerror: (error) => {
      console.error('首页 Widget MCP 协议处理异常:', error.message);
    },
  });
}
