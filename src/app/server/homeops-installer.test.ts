import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, lstat, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildInstallBundleScript } from '@/app/server/homeops-installer/bundle.server';
import type { InstallBundle } from '@/app/server/homeops-installer/bundle.server';
import { HOMEOPS_AGENT_TOKEN_ENV, HOMEOPS_AGENT_TOKEN_NAME, HOMEOPS_SKILL_MODULES, HOMEOPS_SKILL_NAME } from '@/app/server/homeops-installer/skill-catalog';

/** 极简假 HOMEOPS API：验证外部安装器的 HTTP 引导流程，不触碰真实数据库。 */
async function startMockServer(principal: { scopes: string[]; isOwner?: boolean }): Promise<{ port: number; createdTokens: Array<{ name: string; scopes: string[] }>; close: () => Promise<void> }> {
  const createdTokens: Array<{ name: string; scopes: string[] }> = [];
  const server = createServer((request, response) => {
    if (request.url === '/api/v1/capabilities' && request.method === 'GET') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: { principal: { isOwner: principal.isOwner ?? false, scopes: principal.scopes } } }));
      return;
    }
    if (request.url === '/api/v1/admin/security/tokens' && request.method === 'POST') {
      let raw = '';
      request.setEncoding('utf8');
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = JSON.parse(raw);
        createdTokens.push({ name: body.name, scopes: body.scopes });
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: { token: `mst_fake_${body.name}` } }));
      });
      return;
    }
    response.statusCode = 404;
    response.end('not found');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock server 未绑定端口');
  return {
    port: address.port,
    createdTokens,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** 以保存为文件的方式执行安装脚本（bundle.script 写入临时文件后 bash 执行）。 */
function runBundleFile(scriptPath: string, args: string[], env: Record<string, string>): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const child = spawn('bash', [scriptPath, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
    child.on('error', (error) => resolvePromise({ code: null, stdout, stderr: `${stderr}${error.message}` }));
  });
}

/** 以 curl | bash -s 的管道方式执行安装脚本：内容经 stdin 传入，验证自解压不依赖 $0。 */
function runBundlePiped(script: string, args: string[], env: Record<string, string>): Promise<RunResult> {
  return new Promise((resolvePromise) => {
    const child = spawn('bash', ['-s', '--', ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
    child.on('error', (error) => resolvePromise({ code: null, stdout, stderr: `${stderr}${error.message}` }));
    child.stdin.end(script);
  });
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** 从 here-doc 自解压段提取 base64 载荷（不执行脚本）。 */
function extractPayload(bundle: InstallBundle): string {
  const beginMarker = "<<'HOMEOPS_BUNDLE_PAYLOAD'\n";
  const endMarker = '\nHOMEOPS_BUNDLE_PAYLOAD\n';
  const begin = bundle.script.indexOf(beginMarker);
  assert.notEqual(begin, -1, 'launcher 应包含 here-doc 开始标记');
  const payloadStart = begin + beginMarker.length;
  const end = bundle.script.indexOf(endMarker, payloadStart);
  assert.notEqual(end, -1, 'launcher 应包含 here-doc 结束标记');
  return bundle.script.slice(payloadStart, end).trim();
}

test('安装包是自包含 bash 脚本并包含唯一 skill 与安装运行时', async () => {
  const bundle = await buildInstallBundleScript();
  assert.ok(bundle.script.startsWith('#!/usr/bin/env bash'));
  assert.ok(bundle.script.includes("<<'HOMEOPS_BUNDLE_PAYLOAD'"));
  assert.match(bundle.revision, /^[0-9a-f]{12}$/);
  assert.equal((await buildInstallBundleScript()).revision, bundle.revision, '同一内容应产生相同 revision');
  const { gunzipSync } = await import('node:zlib');
  const payload = JSON.parse(gunzipSync(Buffer.from(extractPayload(bundle), 'base64')).toString('utf8'));
  assert.ok(payload.files['install.mjs'], '载荷应包含安装器运行时');
  assert.ok(payload.files['bin/homeops.mjs'], '载荷应包含 homeops CLI');
  assert.ok(payload.files[`skills/${HOMEOPS_SKILL_NAME}/SKILL.md`], '载荷应包含唯一 skill');
  assert.ok(payload.files[`skills/${HOMEOPS_SKILL_NAME}/scripts/invoke.sh`], '载荷应包含 skill 的 invoke 脚本');
  const catalog = JSON.parse(Buffer.from(payload.files['skills.json'], 'base64').toString('utf8'));
  assert.equal(catalog.skill, HOMEOPS_SKILL_NAME);
  assert.deepEqual(catalog.token, { name: HOMEOPS_AGENT_TOKEN_NAME, env: HOMEOPS_AGENT_TOKEN_ENV });
  assert.deepEqual(catalog.modules.map((entry: { name: string }) => entry.name), HOMEOPS_SKILL_MODULES.map((entry) => entry.name));
  assert.ok(bundle.fileCount >= 5, '载荷应包含 CLI、installer、skills.json 与 skill 文件');
});

test('外部安装器：admin:tokens 引导 → 创建单个 Agent Token（scope 并集），写入 0600 env 与 symlink', async () => {
  const mock = await startMockServer({ scopes: ['admin:tokens'] });
  const home = await mkdtemp(join(tmpdir(), 'homeops-install-admin-'));
  const scriptPath = join(home, 'install-homeops.sh');
  await mkdir(home, { recursive: true });
  const { writeFile } = await import('node:fs/promises');
  const bundle = await buildInstallBundleScript();
  await writeFile(scriptPath, bundle.script, { mode: 0o755 });

  await mkdir(join(home, '.homeops'), { recursive: true, mode: 0o700 });
  await writeFile(join(home, '.homeops', '.env'), 'HOMEOPS_ARTIFACTS_API_TOKEN=legacy-per-module\nHOMEOPS_TICKETS_API_TOKEN=retired-per-module\n', { mode: 0o600 });

  try {
    const result = await runBundleFile(scriptPath, ['--api-url', `http://127.0.0.1:${mock.port}`, '--runtime', 'codex', '--modules', 'homeops-netdash', '--token', 'bootstrap-admin'], { HOME: home });
    assert.equal(result.code, 0, `安装器应成功退出：${result.stderr}`);
    assert.equal(mock.createdTokens.length, 1, '应只创建一个 Agent Token');
    assert.deepEqual(mock.createdTokens[0], { name: 'homeops-agent', scopes: ['netdash:read', 'netdash:write'] });

    const env = await readFile(join(home, '.homeops', '.env'), 'utf8');
    assert.ok(env.includes('HOMEOPS_API_URL=http://127.0.0.1'));
    assert.ok(env.includes('HOMEOPS_API_TOKEN=mst_fake_homeops-agent'));
    assert.ok(!env.includes('HOMEOPS_ARTIFACTS_API_TOKEN'), '旧的 per-module 键应被清理');
    assert.ok(!env.includes('HOMEOPS_TICKETS_API_TOKEN'), '已下线的 per-module 键应被清理');
    assert.ok(!env.includes('bootstrap-admin'), 'bootstrap Token 不应写入 env');

    assert.ok(await pathExists(join(home, '.homeops', 'bin', 'homeops.mjs')));
    assert.ok(await pathExists(join(home, '.homeops', 'skills', HOMEOPS_SKILL_NAME, 'SKILL.md')));
    assert.ok(await pathExists(join(home, '.codex', 'skills', HOMEOPS_SKILL_NAME)));
    assert.ok(await pathExists(join(home, '.local', 'bin', 'homeops')));
    assert.ok(!(await pathExists(join(home, '.openclaw', 'workspace', 'skills', HOMEOPS_SKILL_NAME))), 'runtime=codex 不应安装 openclaw');
  } finally {
    await mock.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('外部安装器：非 admin Token 降级为共享 Token 并清理旧 per-skill 键', async () => {
  const mock = await startMockServer({ scopes: ['netdash:read', 'netdash:write'] });
  const home = await mkdtemp(join(tmpdir(), 'homeops-install-shared-'));
  const scriptPath = join(home, 'install-homeops.sh');
  const bundle = await buildInstallBundleScript();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(scriptPath, bundle.script, { mode: 0o755 });
  await mkdir(join(home, '.homeops'), { recursive: true, mode: 0o700 });
  await writeFile(join(home, '.homeops', '.env'), 'HOMEOPS_ARTIFACTS_API_TOKEN=stale-per-skill\nHOMEOPS_API_URL=http://old\n', { mode: 0o600 });

  try {
    const result = await runBundleFile(scriptPath, ['--api-url', `http://127.0.0.1:${mock.port}`, '--runtime', 'openclaw', '--modules', 'homeops-netdash', '--token', 'shared-token'], { HOME: home });
    assert.equal(result.code, 0, `安装器应成功退出：${result.stderr}`);
    assert.equal(mock.createdTokens.length, 0, '非 admin Token 不应创建新 Token');
    const env = await readFile(join(home, '.homeops', '.env'), 'utf8');
    assert.ok(env.includes('HOMEOPS_API_TOKEN=shared-token'));
    assert.ok(!env.includes('HOMEOPS_ARTIFACTS_API_TOKEN'), '应清理旧的 per-module 键');
    assert.ok(await pathExists(join(home, '.openclaw', 'workspace', 'skills', HOMEOPS_SKILL_NAME)));
  } finally {
    await mock.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('外部安装器：curl | bash -s 管道模式自解压成功（不依赖 $0）', async () => {
  const bundle = await buildInstallBundleScript();
  const home = await mkdtemp(join(tmpdir(), 'homeops-install-piped-'));

  try {
    // --skip-tokens：管道测试无需 mock API，专注验证 here-doc 自解压与文件落地。
    const result = await runBundlePiped(bundle.script, ['--api-url', 'http://127.0.0.1:1', '--runtime', 'codex', '--modules', 'homeops-home', '--skip-tokens'], { HOME: home });
    assert.equal(result.code, 0, `管道模式安装器应成功退出：${result.stderr}`);
    assert.ok(await pathExists(join(home, '.homeops', 'bin', 'homeops.mjs')), '管道模式应解压 CLI');
    assert.ok(await pathExists(join(home, '.homeops', 'skills', HOMEOPS_SKILL_NAME, 'SKILL.md')), '管道模式应解压 skill');
    assert.ok(await pathExists(join(home, '.codex', 'skills', HOMEOPS_SKILL_NAME)), '管道模式应创建 runtime symlink');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
