#!/usr/bin/env node
/**
 * HOMEOPS 统一 CLI（纯 HTTP 客户端，不直接读写本地数据库/文件）。
 *
 * 配置解析顺序（后者覆盖前者）：
 *   1. 仓库根目录 .env.local
 *   2. ~/.homeops/.env（0600）
 *   3. 进程环境变量 HOMEOPS_API_URL / HOMEOPS_API_TOKEN
 *
 * 用法：
 *   homeops capabilities [--json]
 *   homeops health [live|ready] [--json]
 *   homeops <domain> <verb> [key=value...] [--data '<json>'] [--file <path>] [--yes] [--json]
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOME_ENV_PATH = join(homedir(), '.homeops', '.env');
const REPO_ENV_PATH = join(REPO_ROOT, '.env.local');
const OPENCLAW_ENV_PATH = join(homedir(), '.openclaw', '.env');

const DOMAIN_TOKEN_SUFFIX = {
  home: 'HOME',
  netdash: 'NETDASH',
  smartHome: 'SMART_HOME',
  aiUsage: 'AI_USAGE',
  aiConfig: 'AI_CONFIG',
  backup: 'BACKUP',
  features: 'FEATURES',
  security: 'SECURITY',
};

function parseEnvFile(path) {
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return {};
  }
  const result = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return result;
}

function loadConfig() {
  return {
    ...parseEnvFile(REPO_ENV_PATH),
    ...parseEnvFile(OPENCLAW_ENV_PATH),
    ...parseEnvFile(HOME_ENV_PATH),
    ...Object.fromEntries(Object.entries(process.env).filter(([, value]) => value !== undefined)),
  };
}

function apiUrl(config) {
  return config.HOMEOPS_API_URL || 'http://127.0.0.1:9999';
}

function apiToken(config, domain) {
  const suffix = DOMAIN_TOKEN_SUFFIX[domain] || domain.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  return (
    config[`HOMEOPS_${suffix}_API_TOKEN`]
    || config.HOMEOPS_API_TOKEN
    || ''
  );
}

function fail(message, code = 1) {
  console.error(`homeops: ${message}`);
  process.exit(code);
}

function printUsage() {
  console.log(`HOMEOPS 统一 CLI

用法：
  homeops capabilities [--domain <domain>] [--json]  列出当前 Token 可见的能力
  homeops describe <domain> <verb> [--json]          查看单个能力的入参、scope 与 confirm
  homeops health [live|ready] [--json]               探活（默认 ready，无需认证）
  homeops <domain> <verb> [选项]                     调用能力

调用选项：
  --data '<json>'       内联 JSON 对象参数（可与 key=value 合并）
  --file <path>         从 JSON 文件读取参数对象
  key=value             附加参数（字符串值；数字/布尔可用 --data 表达）
  --yes                 写/危险操作：自动追加 confirm=CONFIRM
  --json                输出紧凑 JSON（默认输出美化 JSON）
  -h, --help            显示帮助

示例：
  homeops netdash dashboard --json
  homeops backup trigger --yes
  homeops netdash reboot --reason "计划维护" --yes
`);
}

function parseArgs(argv) {
  const args = { domain: null, verb: null, domainFilter: null, params: {}, json: false, yes: false, data: null, file: null, healthTarget: null, help: false };
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--json') args.json = true;
    else if (item === '--yes') args.yes = true;
    else if (item === '-h' || item === '--help') args.help = true;
    else if (item === '--data') {
      args.data = argv[i + 1];
      i += 1;
    } else if (item === '--file') {
      args.file = argv[i + 1];
      i += 1;
    } else if (item === '--domain') {
      args.domainFilter = argv[i + 1];
      if (!args.domainFilter) fail('--domain 缺少参数', 2);
      i += 1;
    } else if (item.startsWith('--')) {
      fail(`未知选项：${item}`, 2);
    } else if (item.includes('=')) {
      const separator = item.indexOf('=');
      args.params[item.slice(0, separator)] = item.slice(separator + 1);
    } else {
      positional.push(item);
    }
  }
  if (args.help) {
    printUsage();
    process.exit(0);
  }
  if (positional.length === 0) {
    printUsage();
    process.exit(2);
  }
  const [first, second, third] = positional;
  if (first === 'capabilities') {
    args.command = 'capabilities';
    if (second) fail(`多余的参数：${second}`, 2);
  } else if (first === 'describe') {
    if (!second || !third) fail('用法：homeops describe <domain> <verb>', 2);
    if (positional.length > 3) fail(`多余的参数：${positional[3]}`, 2);
    args.command = 'describe';
    args.domain = second;
    args.verb = third;
  } else if (first === 'health') {
    args.command = 'health';
    args.healthTarget = second === 'live' ? 'live' : 'ready';
    if (second !== undefined && second !== 'live' && second !== 'ready') fail(`未知 health 目标：${second}`, 2);
    if (positional.length > 2) fail(`多余的参数：${third}`, 2);
  } else {
    if (!second) fail('缺少 verb：homeops <domain> <verb>', 2);
    if (third) fail(`多余的参数：${third}`, 2);
    args.command = 'invoke';
    args.domain = first;
    args.verb = second;
  }
  if (args.domainFilter && args.command !== 'capabilities') fail('--domain 仅用于 capabilities', 2);
  return args;
}

function mergeParams(args) {
  const params = { ...args.params };
  if (args.file) {
    let fileText = '';
    try {
      fileText = readFileSync(resolve(process.cwd(), args.file), 'utf8');
    } catch (error) {
      fail(`无法读取参数文件：${error instanceof Error ? error.message : error}`, 2);
    }
    let fileData;
    try {
      fileData = JSON.parse(fileText);
    } catch {
      fail(`参数文件不是合法 JSON：${args.file}`, 2);
    }
    if (!fileData || typeof fileData !== 'object' || Array.isArray(fileData)) fail('参数文件必须是 JSON 对象', 2);
    Object.assign(params, fileData);
  }
  if (args.data) {
    let inline;
    try {
      inline = JSON.parse(args.data);
    } catch {
      fail('--data 不是合法 JSON', 2);
    }
    if (!inline || typeof inline !== 'object' || Array.isArray(inline)) fail('--data 必须是 JSON 对象', 2);
    Object.assign(params, inline);
  }
  if (args.yes) params.confirm = 'CONFIRM';
  return params;
}

/**
 * 调用 API 并解析 JSON。
 *
 * 不跟随重定向：跨源重定向会丢掉 Authorization，请求最终落到登录页，客户端只会看到一段 HTML。
 * 之前那种情况下 CLI 把 body 当成 JSON 解析失败、body.data 为 undefined，最后打印出 "undefined"，
 * 调用方完全看不出是 URL 换了入口。三类非预期响应都在这里直接报错并带上可操作的建议。
 */
async function requestJson(url, init) {
  const response = await fetch(url, { ...init, redirect: 'manual' });
  const text = await response.text();
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location') || '（未提供 Location）';
    fail(
      `接口返回 ${response.status} 重定向 → ${location}\n`
      + `${host} 已不是 API 入口：请把 HOMEOPS_API_URL 改成重定向后的地址。`
      + '（CLI 不跟随重定向，因为跨源跳转会丢掉 Authorization 头）',
    );
  }
  const contentType = response.headers.get('content-type') || '未知类型';
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    fail(
      `接口返回的不是 JSON（HTTP ${response.status}，${contentType}）：\n`
      + `${text.trim().slice(0, 200) || '（空响应）'}\n`
      + `请求地址：${url}`,
    );
  }
  return { response, body };
}

function print(body, compact) {
  process.stdout.write(`${compact ? JSON.stringify(body) : JSON.stringify(body, null, 2)}\n`);
}

function failHttp(response, body, command) {
  const message = body?.error?.message || body?.message || `HTTP ${response.status}`;
  const details = body?.error?.details;
  if (details !== undefined && details !== null) {
    console.error(`homeops: ${message}\n详情: ${JSON.stringify(details, null, 2)}`);
  } else {
    console.error(`homeops: ${message}`);
  }
  if (response.status === 401) console.error('提示：请设置 HOMEOPS_API_TOKEN；或运行一键安装脚本（curl .../api/v1/public/install-homeops.sh | bash）带 --token 生成凭据。');
  process.exit(command === 'health' ? (response.ok ? 0 : 1) : 1);
}

/** capabilities 用哪个 Token：指定域时优先该域 Token，否则任意可用 Token（可见集合由 scope 决定）。 */
function capabilitiesToken(config, domain) {
  if (domain) return apiToken(config, domain);
  return config.HOMEOPS_API_TOKEN
    || Object.entries(DOMAIN_TOKEN_SUFFIX).map(([item]) => apiToken(config, item)).find(Boolean)
    || '';
}

async function fetchCapabilities(config, domain) {
  const url = `${apiUrl(config).replace(/\/$/, '')}/api/v1/capabilities`;
  const token = capabilitiesToken(config, domain);
  const { response, body } = await requestJson(url, {
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!response.ok) failHttp(response, body, 'capabilities');
  return body?.data ?? {};
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();

  if (args.command === 'capabilities') {
    const data = await fetchCapabilities(config, args.domainFilter);
    const tools = Array.isArray(data.tools) ? data.tools : [];
    print(
      args.domainFilter
        ? { ...data, tools: tools.filter((tool) => tool.domain === args.domainFilter) }
        : data,
      args.json,
    );
    return;
  }

  if (args.command === 'describe') {
    const data = await fetchCapabilities(config, args.domain);
    const tools = Array.isArray(data.tools) ? data.tools : [];
    const toolName = `${args.domain}_${args.verb}`;
    const entry = tools.find((tool) => tool.tool === toolName);
    if (!entry) {
      const available = tools.filter((tool) => tool.domain === args.domain).map((tool) => tool.verb);
      fail(
        available.length > 0
          ? `能力不可见或不存在：${toolName}\n本域可用 verb：${available.join(', ')}`
          : `能力不可见：${toolName}\n该 Token 在 ${args.domain} 域没有任何可见能力（scope 不足或功能模块已关闭）`,
        1,
      );
    }
    print(entry, args.json);
    return;
  }

  if (args.command === 'health') {
    const url = `${apiUrl(config).replace(/\/$/, '')}/api/health/${args.healthTarget}`;
    const { response, body } = await requestJson(url, {});
    if (!response.ok) failHttp(response, body, 'health');
    print(body, args.json);
    return;
  }

  const token = apiToken(config, args.domain);
  if (!token) fail(`未找到 ${args.domain} 域的 API Token：请设置 HOMEOPS_${DOMAIN_TOKEN_SUFFIX[args.domain] || 'API'}_API_TOKEN`);
  const url = `${apiUrl(config).replace(/\/$/, '')}/api/v1/capabilities/invoke`;
  const params = mergeParams(args);
  const { response, body } = await requestJson(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: args.domain, verb: args.verb, params }),
  });
  if (!response.ok) failHttp(response, body, 'invoke');
  // 信封里没有 data 说明服务端没按 v1 契约返回（常见于被网关/登录页拦截），
  // 直接报出来比打印一个 "undefined" 有用。
  if (!body || typeof body !== 'object' || !('data' in body)) {
    fail(`接口返回缺少 data 字段（HTTP ${response.status}）：${JSON.stringify(body)?.slice(0, 200) ?? '（空响应）'}`);
  }
  print(body.data, args.json);
}

main().catch((error) => {
  console.error('homeops: 执行失败:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
