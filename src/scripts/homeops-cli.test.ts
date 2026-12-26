import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';

const CLI_PATH = join(process.cwd(), 'bin', 'homeops.mjs');

interface ToolEntry {
  tool: string;
  domain: string;
  verb: string;
  scope: string;
}

const TOOLS: ToolEntry[] = [
  { tool: 'netdash_dashboard', domain: 'netdash', verb: 'dashboard', scope: 'netdash:read' },
  { tool: 'netdash_reboot', domain: 'netdash', verb: 'reboot', scope: 'netdash:write' },
  { tool: 'home_widgets_list', domain: 'home', verb: 'widgets_list', scope: 'home:widgets:read' },
];

/** 极简假能力面：只覆盖 CLI 的 capabilities/describe 两条只读路径。 */
async function startCapabilitiesServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    if (request.url !== '/api/v1/capabilities') {
      response.statusCode = 404;
      response.end('not found');
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      data: {
        server: 'homeops',
        principal: { type: 'token', scopes: ['netdash:read'] },
        tools: TOOLS.map((tool) => ({
          ...tool,
          title: tool.tool,
          description: `${tool.tool} description`,
          feature: null,
          confirmRequired: false,
          confirmLabel: null,
          annotations: {},
          inputSchema: { type: 'object', properties: {} },
        })),
      },
    }));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server 未绑定端口');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/** 复刻「域名换了入口」的网关行为：整站 308 到新地址，路径与 Authorization 一起丢掉。 */
async function startRedirectingServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.statusCode = 308;
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.setHeader('location', 'https://homeops.example.com:6443/');
    response.end('');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server 未绑定端口');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/** 重定向落到登录页：HTTP 200 + HTML，是「JSON 解析失败 / undefined」的真实来源。 */
async function startHtmlServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end('<!DOCTYPE html><html><body>login</body></html>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server 未绑定端口');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(url: string, args: string[]): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      env: {
        ...process.env,
        HOMEOPS_API_URL: url,
        HOMEOPS_API_TOKEN: '',
        HOMEOPS_NETDASH_API_TOKEN: 'netdash-token',
        HOMEOPS_HOME_API_TOKEN: 'home-token',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.on('data', (chunk: string) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

test('homeops capabilities --domain 只返回该域能力', async () => {
  const server = await startCapabilitiesServer();
  try {
    const result = await runCli(server.url, ['capabilities', '--domain', 'netdash', '--json']);
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.deepEqual(body.tools.map((tool: ToolEntry) => tool.tool), ['netdash_dashboard', 'netdash_reboot']);
    assert.equal(body.server, 'homeops');
  } finally {
    await server.close();
  }
});

test('homeops describe 返回单个能力的 scope 与 schema', async () => {
  const server = await startCapabilitiesServer();
  try {
    const result = await runCli(server.url, ['describe', 'netdash', 'reboot', '--json']);
    assert.equal(result.code, 0, result.stderr);
    const body = JSON.parse(result.stdout);
    assert.equal(body.tool, 'netdash_reboot');
    assert.equal(body.scope, 'netdash:write');
    assert.deepEqual(body.inputSchema, { type: 'object', properties: {} });
  } finally {
    await server.close();
  }
});

test('homeops describe 对不可见能力给出可用的 verb 列表', async () => {
  const server = await startCapabilitiesServer();
  try {
    const result = await runCli(server.url, ['describe', 'netdash', 'delete']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /netdash_delete/);
    assert.match(result.stderr, /本域可用 verb：dashboard, reboot/);
  } finally {
    await server.close();
  }
});

test('接口重定向时报错指出新入口，而不是打印 undefined', async () => {
  const server = await startRedirectingServer();
  try {
    const result = await runCli(server.url, ['netdash', 'reboot', '--data', '{"reason":"x"}']);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, '', '失败时不应往 stdout 写任何内容');
    assert.match(result.stderr, /308 重定向/);
    assert.match(result.stderr, /homeops\.example\.com:6443/);
    assert.match(result.stderr, /HOMEOPS_API_URL/);
  } finally {
    await server.close();
  }
});

test('返回 HTML 登录页时报错说明不是 JSON，而不是打印 undefined', async () => {
  const server = await startHtmlServer();
  try {
    for (const args of [['netdash', 'reboot', '--data', '{"reason":"x"}'], ['capabilities']]) {
      const result = await runCli(server.url, args);
      assert.equal(result.code, 1, result.stderr);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /不是 JSON/);
      assert.match(result.stderr, /text\/html/);
    }
  } finally {
    await server.close();
  }
});
