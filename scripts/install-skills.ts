#!/usr/bin/env node
/**
 * HOMEOPS Skill 安装器（运行时无关）。
 *
 * 用法：npm run skills:install -- [--runtime openclaw|codex|all] [--modules a,b] [--api-url URL] [--skip-tokens] [--dry-run]
 *
 * 行为：
 *  1. 将唯一的 skills/homeops/ 链接（symlink）到
 *     ~/.openclaw/workspace/skills/ 与 ~/.codex/skills/（二选一或 both）。
 *  2. 生成单个 Agent Token（scope = 所选模块并集，只存哈希），明文写入
 *     ~/.homeops/.env 的 HOMEOPS_API_TOKEN（0600），复用同名有效 Token。
 *  3. 将仓库 bin/homeops.mjs 链接到 ~/.local/bin/homeops。
 *
 * 明文 Token 永不输出到终端；--dry-run 只读校验并打印计划。
 */
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { config as loadEnv } from 'dotenv';

import {
  HOMEOPS_AGENT_TOKEN_ENV,
  HOMEOPS_AGENT_TOKEN_NAME,
  HOMEOPS_SKILL_MODULES,
  HOMEOPS_SKILL_NAME,
  legacyModuleEnvKeys,
  unionModuleScopes,
} from '@/app/server/homeops-installer/skill-catalog';
import type { SkillModule } from '@/app/server/homeops-installer/skill-catalog';

const ROOT = resolve(__dirname, '..');
const HOME = homedir();
const HOME_ENV_DIR = join(HOME, '.homeops');
const HOME_ENV_PATH = join(HOME_ENV_DIR, '.env');
const LOCAL_BIN_DIR = join(HOME, '.local', 'bin');
const OPENCLAW_SKILLS_DIR = join(HOME, '.openclaw', 'workspace', 'skills');
const CODEX_SKILLS_DIR = join(HOME, '.codex', 'skills');

/** 模块目录单一事实源：与外部一键安装器共用（一个模块 = 一个最小 scope Token）。 */
const MODULES = HOMEOPS_SKILL_MODULES;

interface CliOptions {
  runtimes: ('openclaw' | 'codex')[];
  modules: SkillModule[];
  apiUrl: string;
  skipTokens: boolean;
  dryRun: boolean;
}

function tokenName(): string {
  return HOMEOPS_AGENT_TOKEN_NAME;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { runtimes: [], modules: [...MODULES], apiUrl: 'http://127.0.0.1:9999', skipTokens: false, dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === '--dry-run') options.dryRun = true;
    else if (item === '--skip-tokens') options.skipTokens = true;
    else if (item === '--runtime' || item === '--api-url' || item === '--modules' || item === '--skills') {
      const value = argv[index + 1];
      if (!value) throw new Error(`${item} 缺少参数`);
      if (item === '--runtime') {
        const runtimes = value === 'all' ? ['openclaw', 'codex'] : [value];
        for (const runtime of runtimes) {
          if (runtime !== 'openclaw' && runtime !== 'codex') throw new Error(`--runtime 仅支持 openclaw|codex|all，收到 ${runtime}`);
        }
        options.runtimes = runtimes as ('openclaw' | 'codex')[];
      } else if (item === '--api-url') {
        options.apiUrl = value.trim();
      } else {
        const selected = value.split(',').map((part) => part.trim()).filter(Boolean);
        if (selected.length === 0) throw new Error('--modules 不能为空');
        const byName = new Map<string, SkillModule>(MODULES.map((module) => [module.name, module]));
        options.modules = selected.map((name) => {
          const entry = byName.get(name);
          if (!entry) throw new Error(`未知模块：${name}（可选：${[...byName.keys()].join(', ')}）`);
          return entry;
        });
      }
      index += 1;
    } else {
      throw new Error(`未知参数：${item}`);
    }
  }
  if (options.runtimes.length === 0) options.runtimes = ['openclaw', 'codex'];
  return options;
}

function readEnvValues(contents: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    const raw = line.slice(separator + 1).trim();
    const value = (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
      ? raw.slice(1, -1)
      : raw;
    values.set(key, value);
  }
  return values;
}

function writeEnvValues(contents: string, updates: Map<string, string>, removeKeys: readonly string[] = []): string {
  const pending = new Map(updates);
  const removed = new Set(removeKeys);
  const lines = contents.split(/\r?\n/).filter((rawLine) => {
    if (rawLine.trim().startsWith('#')) return true;
    const separator = rawLine.indexOf('=');
    return separator < 1 || !removed.has(rawLine.slice(0, separator).trim());
  }).map((rawLine) => {
    const separator = rawLine.indexOf('=');
    if (separator < 1 || rawLine.trim().startsWith('#')) return rawLine;
    const key = rawLine.slice(0, separator).trim();
    if (!pending.has(key)) return rawLine;
    const value = pending.get(key) ?? '';
    pending.delete(key);
    return `${key}=${value}`;
  });
  while (lines.length > 0 && lines.at(-1) === '') lines.pop();
  if (pending.size > 0 && lines.length > 0) lines.push('');
  for (const [key, value] of pending) lines.push(`${key}=${value}`);
  return `${lines.join('\n')}\n`;
}

async function ensureToken(scopes: readonly string[], envValues: Map<string, string>, dryRun: boolean): Promise<{ token: string; reused: boolean }> {
  const existingToken = envValues.get(HOMEOPS_AGENT_TOKEN_ENV)?.trim() || '';
  if (existingToken) {
    if (dryRun) return { token: existingToken, reused: true };
    const { getRepositories } = await import('@/app/server/repositories');
    const record = await getRepositories().apiToken.verifyByToken(existingToken);
    const reusable = Boolean(record && scopes.every((scope) => record.scopes.includes(scope)));
    if (reusable) return { token: existingToken, reused: true };
  }
  if (dryRun) return { token: '', reused: false };

  const [{ getRepositories }, { generateApiToken }] = await Promise.all([
    import('@/app/server/repositories'),
    import('@/app/server/repositories/api-token.repository'),
  ]);
  const repositories = getRepositories();
  for (const record of await repositories.apiToken.listActive()) {
    if (record.name === tokenName()) await repositories.apiToken.revoke(record.id);
  }
  const generated = generateApiToken();
  await repositories.apiToken.create({
    name: tokenName(),
    prefix: generated.prefix,
    tokenHash: generated.tokenHash,
    scopes: [...scopes],
    expiresAt: null,
  });
  return { token: generated.token, reused: false };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** 合并前 skill 按域拆分（homeops-<domain>）；清理旧软链，避免留下悬空引用。 */
async function removeLegacySkillLinks(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isSymbolicLink() || !entry.name.startsWith('homeops-')) continue;
    await rm(join(dir, entry.name), { force: true });
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  loadEnv({ path: join(ROOT, '.env.local'), override: true, quiet: true });

  const envContents = await readFile(HOME_ENV_PATH, 'utf8').catch(() => '');
  const envValues = readEnvValues(envContents);
  const updates = new Map<string, string>([['HOMEOPS_API_URL', options.apiUrl]]);
  const tokenLines: string[] = [];
  const linkPlans: string[] = [];
  const tokenPlans: string[] = [];

  const scopes = unionModuleScopes(options.modules);
  const legacyKeys = legacyModuleEnvKeys();
  if (options.skipTokens) {
    tokenPlans.push('  --skip-tokens：只安装 skill 与 CLI，不创建/改写任何 Token');
  } else {
    const { token, reused } = await ensureToken(scopes, envValues, options.dryRun);
    updates.set(HOMEOPS_AGENT_TOKEN_ENV, token || '<generated-on-install>');
    tokenPlans.push(`  ${HOMEOPS_AGENT_TOKEN_NAME}（scope: ${scopes.join(', ')}）${reused ? '复用现有 Token' : '新建 Token'}${options.dryRun && !reused ? '（dry-run，未实际创建）' : ''}`);
    if (!options.dryRun && token) tokenLines.push(`${HOMEOPS_AGENT_TOKEN_NAME} -> token prefix ${token.slice(0, 12)}`);
  }

  const skillSource = join(ROOT, 'skills', HOMEOPS_SKILL_NAME);
  for (const runtime of options.runtimes) {
    const targetRoot = runtime === 'openclaw' ? OPENCLAW_SKILLS_DIR : CODEX_SKILLS_DIR;
    const target = join(targetRoot, HOMEOPS_SKILL_NAME);
    const exists = await pathExists(target);
    linkPlans.push(`  ${exists ? '已存在，跳过' : 'symlink'} ${target} -> ${skillSource}`);
    if (!options.dryRun) {
      await mkdir(targetRoot, { recursive: true, mode: 0o700 });
      await removeLegacySkillLinks(targetRoot);
      if (!exists) await symlink(skillSource, target, 'dir');
    }
  }

  const homeopsTarget = join(LOCAL_BIN_DIR, 'homeops');
  const homeopsExists = await pathExists(homeopsTarget);
  linkPlans.push(`  ${homeopsExists ? '已存在，跳过' : 'symlink'} ${homeopsTarget} -> ${join(ROOT, 'bin', 'homeops.mjs')}`);
  if (!options.dryRun && !homeopsExists) {
    await mkdir(LOCAL_BIN_DIR, { recursive: true, mode: 0o700 });
    await symlink(join(ROOT, 'bin', 'homeops.mjs'), homeopsTarget);
    await chmod(join(ROOT, 'bin', 'homeops.mjs'), 0o755);
  }

  console.log('HOMEOPS Skill 安装计划：');
  console.log(`- 运行时: ${options.runtimes.join(', ') || '(无)'}`);
  console.log(`- API URL: ${options.apiUrl}`);
  console.log(`- 凭据文件: ${HOME_ENV_PATH}（0600）`);
  console.log('Token 计划:');
  for (const line of tokenPlans) console.log(line);
  console.log('链接计划:');
  for (const line of linkPlans) console.log(line);

  if (options.dryRun) {
    console.log('dry-run：未写入任何文件、未创建任何 Token。');
    return;
  }

  await mkdir(HOME_ENV_DIR, { recursive: true, mode: 0o700 });
  const nextContents = writeEnvValues(envContents, updates, options.skipTokens ? [] : legacyKeys);
  const temporaryPath = `${HOME_ENV_PATH}.tmp-${process.pid}`;
  await writeFile(temporaryPath, nextContents, { encoding: 'utf8', mode: 0o600 });
  await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, HOME_ENV_PATH);

  console.log('\n安装完成：');
  for (const line of tokenLines) console.log(line);
  console.log('Token 明文仅保存在 ~/.homeops/.env（0600），未在终端输出。');
}

void main().catch((error) => {
  console.error('Skill 安装失败:', error);
  process.exitCode = 1;
});
