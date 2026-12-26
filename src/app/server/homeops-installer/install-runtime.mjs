#!/usr/bin/env node
/**
 * HOMEOPS 外部一键安装器（自包含、零依赖，Node >= 24 的全局 fetch）。
 *
 * 运行方式（由 install-homeops.sh 解包后调用）：
 *   node install.mjs --api-url https://api.example.com [选项]
 *
 * 引导凭据的三种方式：
 *   1. --token <TOKEN>：持有 admin:tokens / `*` scope 或 OWNER → 创建单个 Agent Token
 *      （scope = 所选模块并集）；否则直接把该 Token 写成 HOMEOPS_API_TOKEN 复用。
 *   2. --user <USERNAME>：交互式输入密码登录 OWNER Session 后创建最小 scope Token。
 *   3. --skip-tokens：只安装 skill 与 CLI，凭据由用户稍后手工补进 ~/.homeops/.env。
 *
 * 安装产物只有一个 skill（默认 homeops，内部按模块分节）与一个 Agent Token。
 * 明文 Token 只写入 ~/.homeops/.env（0600），永不输出到终端。
 */
import { chmod, cp, lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUNDLE_ROOT = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const HOME_DIR = join(HOME, '.homeops');
const ENV_PATH = join(HOME_DIR, '.env');
const CLI_TARGET = join(HOME_DIR, 'bin', 'homeops.mjs');
const SKILLS_TARGET = join(HOME_DIR, 'skills');
const LOCAL_BIN = join(HOME, '.local', 'bin', 'homeops');
const RUNTIME_SKILL_DIRS = {
  openclaw: join(HOME, '.openclaw', 'workspace', 'skills'),
  codex: join(HOME, '.codex', 'skills'),
};

function fail(message) {
  console.error(`[homeops-install] ✗ ${message}`);
  process.exit(1);
}

function warn(message) {
  console.warn(`[homeops-install] ⚠ ${message}`);
}

function parseArgs(argv) {
  const options = {
    apiUrl: 'http://127.0.0.1:9999',
    runtimes: ['openclaw', 'codex'],
    modules: null,
    token: null,
    user: null,
    skipTokens: false,
    dryRun: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    const next = argv[index + 1];
    if (item === '-h' || item === '--help') options.help = true;
    else if (item === '--api-url') { options.apiUrl = requireValue(item, next); index += 1; }
    else if (item === '--runtime') {
      const value = requireValue(item, next);
      options.runtimes = value === 'all' ? ['openclaw', 'codex'] : [value];
      for (const runtime of options.runtimes) {
        if (!['openclaw', 'codex'].includes(runtime)) fail(`--runtime 仅支持 openclaw|codex|all，收到 ${runtime}`);
      }
      index += 1;
    } else if (item === '--modules' || item === '--skills') { options.modules = requireValue(item, next); index += 1; }
    else if (item === '--token') { options.token = requireValue(item, next); index += 1; }
    else if (item === '--user') { options.user = requireValue(item, next); index += 1; }
    else if (item === '--skip-tokens') options.skipTokens = true;
    else if (item === '--dry-run') options.dryRun = true;
    else fail(`未知参数：${item}`);
  }
  return options;
}

function requireValue(item, value) {
  if (!value || value.startsWith('--')) fail(`${item} 缺少参数`);
  return value;
}

function usage() {
  console.log(`HOMEOPS 一键安装器

用法：
  node install.mjs --api-url <URL> [选项]

选项：
  --api-url <URL>          HOMEOPS 服务地址（默认 http://127.0.0.1:9999）
  --runtime <rt>           openclaw | codex | all（默认 all）
  --modules <a,b>          只授予这些模块的 scope（默认全部模块；名称见 skills.json）
  --token <TOKEN>          Bootstrap Bearer Token（admin:tokens → 创建单个 Agent Token；否则直接复用该 Token）
  --user <USERNAME>        OWNER 用户名（交互式输入密码登录后建 Token）
  --skip-tokens            跳过凭据引导，只安装 skill 与 CLI
  --dry-run                只打印计划，不写文件、不建 Token
`);
}

async function loadCatalog() {
  const raw = await readFile(join(BUNDLE_ROOT, 'skills.json'), 'utf8');
  const parsed = JSON.parse(raw);
  const modules = Array.isArray(parsed) ? parsed : parsed?.modules;
  if (!Array.isArray(modules) || modules.length === 0) fail('安装包缺少 skills.json 模块清单');
  return {
    skill: typeof parsed?.skill === 'string' && parsed.skill ? parsed.skill : 'homeops',
    token: {
      name: typeof parsed?.token?.name === 'string' && parsed.token.name ? parsed.token.name : 'homeops-agent',
      env: typeof parsed?.token?.env === 'string' && parsed.token.env ? parsed.token.env : 'HOMEOPS_API_TOKEN',
    },
    legacyEnvKeys: Array.isArray(parsed?.legacyEnvKeys)
      ? parsed.legacyEnvKeys.filter((item) => typeof item === 'string' && item)
      : [],
    modules,
  };
}

function selectModules(modules, requested) {
  if (!requested) return modules;
  const wanted = requested.split(',').map((item) => item.trim()).filter(Boolean);
  if (wanted.length === 0) fail('--modules 不能为空');
  const byName = new Map(modules.map((entry) => [entry.name, entry]));
  const missing = wanted.filter((name) => !byName.has(name));
  if (missing.length > 0) fail(`未知模块：${missing.join(', ')}（可选：${[...byName.keys()].join(', ')}）`);
  return wanted.map((name) => byName.get(name));
}

function normalizeApiUrl(value) {
  const trimmed = String(value).trim().replace(/\/+$/, '');
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error();
    return url.toString().replace(/\/+$/, '');
  } catch {
    fail(`--api-url 无效：${value}`);
  }
}

async function requestJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { raw: text.slice(0, 500) };
  }
  return { response, body };
}

async function probePrincipal(apiUrl, token) {
  const { response, body } = await requestJson(`${apiUrl}/api/v1/capabilities`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) fail(`Token 校验失败：HTTP ${response.status} ${body?.error?.message ?? ''}`);
  return body?.data?.principal ?? null;
}

function canAdminister(principal) {
  if (!principal) return false;
  const scopes = Array.isArray(principal.scopes) ? principal.scopes : [];
  return Boolean(principal.isOwner) || scopes.includes('*') || scopes.includes('admin:tokens');
}

async function createToken(apiUrl, headers, token) {
  const { response, body } = await requestJson(`${apiUrl}/api/v1/admin/security/tokens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      name: token.name,
      scopes: token.scopes,
      expiresAt: null,
    }),
  });
  if (!response.ok) fail(`创建 ${token.name} Token 失败：HTTP ${response.status} ${body?.error?.message ?? ''}`);
  const plaintext = body?.data?.token;
  if (!plaintext) fail(`创建 ${token.name} Token 失败：响应缺少明文 Token`);
  return plaintext;
}

async function signIn(apiUrl, username, password) {
  const { response, body } = await requestJson(`${apiUrl}/api/auth/sign-in/username`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!response.ok) fail(`登录失败：HTTP ${response.status} ${body?.error?.message ?? body?.message ?? ''}`);
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') ?? ''];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith('better-auth.session_token='));
  if (!sessionCookie) fail('登录响应缺少 Session Cookie');
  return {
    Cookie: sessionCookie.split(';')[0],
    // Session Cookie 写请求在代理层校验 Origin；CLI 显式携带同源 Origin 以满足同源校验。
    Origin: new URL(apiUrl).origin,
  };
}

async function readPassword() {
  if (!process.stdin.isTTY) fail('需要交互式密码输入：请改用 --token 或 --skip-tokens');
  const chars = [];
  process.stderr.write('密码: ');
  process.stdin.setRawMode(true);
  for await (const chunk of process.stdin) {
    for (const char of String(chunk)) {
      if (char === '\r' || char === '\n') {
        process.stdin.setRawMode(false);
        process.stderr.write('\n');
        return chars.join('');
      }
      if (char === '\u0003') {
        process.stdin.setRawMode(false);
        process.stderr.write('\n');
        process.exit(130);
      }
      if (char === '\u007f' || char === '\b') chars.pop();
      else chars.push(char);
    }
  }
  process.stdin.setRawMode(false);
  return chars.join('');
}

function writeEnv(contents, updates, removeKeys = []) {
  const removed = new Set(removeKeys);
  const pending = new Map(updates);
  const lines = contents.split(/\r?\n/).filter((rawLine) => {
    if (rawLine.trim().startsWith('#')) return true;
    const separator = rawLine.indexOf('=');
    return separator < 1 || !removed.has(rawLine.slice(0, separator).trim());
  }).map((rawLine) => {
    const separator = rawLine.indexOf('=');
    if (separator < 1 || rawLine.trim().startsWith('#')) return rawLine;
    const key = rawLine.slice(0, separator).trim();
    if (!pending.has(key)) return rawLine;
    const value = pending.get(key);
    pending.delete(key);
    return `${key}=${value}`;
  });
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  if (pending.size > 0 && lines.length > 0) lines.push('');
  for (const [key, value] of pending) lines.push(`${key}=${value}`);
  return `${lines.join('\n')}\n`;
}

async function lstatSafe(path) {
  try {
    return await lstat(path);
  } catch {
    return null;
  }
}

/** 合并前 skill 按域拆分（homeops-<domain>）；清理这些旧软链，避免留下悬空链接。 */
async function removeLegacySkillLinks(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || !entry.name.startsWith('homeops-')) continue;
    await rm(join(dir, entry.name), { force: true });
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  const apiUrl = normalizeApiUrl(options.apiUrl);
  const { skill: skillName, token: tokenInfo, legacyEnvKeys, modules: catalog } = await loadCatalog();
  const modules = selectModules(catalog, options.modules);
  const scopes = [...new Set(modules.flatMap((entry) => entry.scopes))];
  const legacyTokenKeys = [...new Set([
    ...catalog.map((entry) => `HOMEOPS_${entry.suffix}_API_TOKEN`),
    ...legacyEnvKeys,
  ])];

  // ---- 凭据引导计划：一个 Agent 一个 Token（scope = 所选模块并集） ----
  let tokenMode = 'skip';
  const tokenUpdates = new Map();
  if (options.token) {
    const principal = await probePrincipal(apiUrl, options.token);
    if (canAdminister(principal)) {
      if (principal.tokenName === tokenInfo.name) {
        // 传入的就是 Agent 接入页签发的 Agent Token：直接复用，避免重复签发。
        tokenMode = 'shared';
        tokenUpdates.set(tokenInfo.env, options.token);
      } else {
        tokenMode = 'created';
        if (!options.dryRun) {
          tokenUpdates.set(tokenInfo.env, await createToken(apiUrl, { Authorization: `Bearer ${options.token}` }, { name: tokenInfo.name, scopes }));
        }
      }
    } else {
      tokenMode = 'shared';
      tokenUpdates.set(tokenInfo.env, options.token);
    }
  } else if (options.user && !options.skipTokens) {
    tokenMode = 'created';
    if (!options.dryRun) {
      const password = await readPassword();
      const headers = await signIn(apiUrl, options.user, password);
      tokenUpdates.set(tokenInfo.env, await createToken(apiUrl, headers, { name: tokenInfo.name, scopes }));
    }
  } else if (!options.skipTokens) {
    warn('未提供 --token/--user/--skip-tokens：只安装 skill 与 CLI，凭据请稍后手工写入 ~/.homeops/.env');
  }

  // ---- 安装计划 ----
  const plans = [];
  const cliExists = Boolean(await lstatSafe(CLI_TARGET));
  plans.push(`${cliExists ? '更新' : '写入'} CLI → ${CLI_TARGET}`);
  plans.push(`写入 skill → ${join(SKILLS_TARGET, skillName)}`);
  for (const runtime of options.runtimes) {
    const target = join(RUNTIME_SKILL_DIRS[runtime], skillName);
    const targetExists = Boolean(await lstatSafe(target));
    plans.push(`${targetExists ? '已存在，跳过' : 'symlink'} ${target} → ${join(SKILLS_TARGET, skillName)}`);
  }
  const linkExists = Boolean(await lstatSafe(LOCAL_BIN));
  plans.push(`${linkExists ? '已存在，跳过' : 'symlink'} ${LOCAL_BIN} → ${CLI_TARGET}`);

  console.log('HOMEOPS 一键安装计划：');
  console.log(`- API URL: ${apiUrl}`);
  console.log(`- 运行时: ${options.runtimes.join(', ')}`);
  console.log(`- Skill: ${skillName}（模块：${modules.map((entry) => entry.domain).join(', ')}）`);
  console.log(`- 凭据模式: ${tokenMode === 'created' ? '创建单个 Agent Token（scope = 所选模块并集）' : tokenMode === 'shared' ? '复用提供的 Token' : '跳过（手工配置）'}`);
  console.log(`- Token: ${tokenInfo.env}（scope: ${scopes.join(', ')}）`);
  console.log(`- 凭据文件: ${ENV_PATH}（0600）`);
  for (const line of plans) console.log(`  ${line}`);

  if (options.dryRun) {
    console.log('dry-run：未写文件、未创建 Token。');
    return;
  }

  // ---- 写入凭据（0600，Token 明文不输出） ----
  const envContents = await readFile(ENV_PATH, 'utf8').catch(() => '');
  const updates = new Map([['HOMEOPS_API_URL', apiUrl], ...tokenUpdates]);
  // 写入新 Token 时清掉旧的 per-module 键，避免它们抢在 HOMEOPS_API_TOKEN 前面生效。
  const nextEnv = writeEnv(envContents, updates, tokenMode === 'skip' ? [] : legacyTokenKeys);
  await mkdir(HOME_DIR, { recursive: true, mode: 0o700 });
  await writeFile(ENV_PATH, nextEnv, { encoding: 'utf8', mode: 0o600 });
  await chmod(ENV_PATH, 0o600);

  // ---- 安装 CLI 与 skill ----
  await mkdir(join(HOME_DIR, 'bin'), { recursive: true, mode: 0o700 });
  await mkdir(SKILLS_TARGET, { recursive: true, mode: 0o700 });
  await writeFile(CLI_TARGET, await readFile(join(BUNDLE_ROOT, 'bin', 'homeops.mjs')), { mode: 0o755 });
  await chmod(CLI_TARGET, 0o755);
  const bundleSkill = join(BUNDLE_ROOT, 'skills', skillName);
  const targetSkill = join(SKILLS_TARGET, skillName);
  await rm(targetSkill, { recursive: true, force: true });
  await cp(bundleSkill, targetSkill, { recursive: true });
  for (const runtime of options.runtimes) {
    const targetDir = RUNTIME_SKILL_DIRS[runtime];
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    await removeLegacySkillLinks(targetDir);
    const target = join(targetDir, skillName);
    if (await lstatSafe(target)) continue;
    await symlink(targetSkill, target, 'dir');
  }
  if (!(await lstatSafe(LOCAL_BIN))) {
    await mkdir(join(HOME, '.local', 'bin'), { recursive: true, mode: 0o700 });
    await symlink(CLI_TARGET, LOCAL_BIN);
  }

  console.log('\n安装完成：');
  console.log(`- CLI: ${LOCAL_BIN}`);
  console.log(`- Skill 目录: ${[...new Set(options.runtimes)].map((runtime) => RUNTIME_SKILL_DIRS[runtime]).join('、')}`);
  console.log('- 凭据已写入 ~/.homeops/.env（0600），Token 明文未在终端输出。');
  console.log('验证：homeops capabilities --json');
}

main().catch((error) => {
  console.error('[homeops-install] ✗ 安装失败:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
