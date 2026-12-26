import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

import {
  HOMEOPS_AGENT_TOKEN_ENV,
  HOMEOPS_AGENT_TOKEN_NAME,
  HOMEOPS_SKILL_MODULES,
  HOMEOPS_SKILL_NAME,
  legacyModuleEnvKeys,
} from '@/app/server/homeops-installer/skill-catalog';

/**
 * 生成自包含的一键安装脚本 install-homeops.sh：
 *   1. 一个极小的 bash 启动器：校验 Node、把内嵌 gzip+base64 载荷解包到
 *      ~/.homeops/.bundle，然后 exec 其中的 install.mjs。
 *   2. 载荷包含：install.mjs（安装器运行时）、bin/homeops.mjs（CLI）、
 *      skills/homeops/**（唯一 skill，内部按模块分节）与 skills.json（模块目录单一事实源）。
 *
 * 无需 tar/base64 等系统工具：解包只依赖 Node（安装器本身要求 Node >= 24）。
 */

const REPO_ROOT = resolve(process.cwd());

interface BundleFile {
  path: string;
  content: string;
}

async function collectFiles(files: BundleFile[], base: string, dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(files, base, full);
    } else if (entry.isFile()) {
      files.push({ path: relative(base, full).split('\\').join('/'), content: await readFile(full, 'utf8') });
    }
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface InstallBundle {
  script: string;
  fileCount: number;
  byteLength: number;
  version: string;
  /** 内容指纹：skill / CLI / 安装器任一改动都会变化，用于确认线上是否已更新。 */
  revision: string;
}

export async function buildInstallBundleScript(version = '1.0.0'): Promise<InstallBundle> {
  const files: BundleFile[] = [
    {
      path: 'install.mjs',
      content: await readFile(join(REPO_ROOT, 'src/app/server/homeops-installer/install-runtime.mjs'), 'utf8'),
    },
    {
      path: 'bin/homeops.mjs',
      content: await readFile(join(REPO_ROOT, 'bin', 'homeops.mjs'), 'utf8'),
    },
    {
      path: 'skills.json',
      content: JSON.stringify({
        skill: HOMEOPS_SKILL_NAME,
        token: { name: HOMEOPS_AGENT_TOKEN_NAME, env: HOMEOPS_AGENT_TOKEN_ENV },
        legacyEnvKeys: legacyModuleEnvKeys(),
        modules: HOMEOPS_SKILL_MODULES.map((entry) => ({
          name: entry.name,
          domain: entry.domain,
          suffix: entry.suffix,
          scopes: [...entry.scopes],
        })),
      }, null, 2),
    },
  ];

  const skillDir = join(REPO_ROOT, 'skills', HOMEOPS_SKILL_NAME);
  const dirStat = await stat(skillDir).catch(() => null);
  if (!dirStat?.isDirectory()) throw new Error(`skill 目录缺失：${skillDir}`);
  // base 使用仓库根，保证解包路径为 skills/<name>/...，与 install.mjs 的期望一致。
  await collectFiles(files, REPO_ROOT, skillDir);

  const revision = createHash('sha256')
    .update(files.map((file) => `${file.path}\u0000${file.content}`).join('\u0000'))
    .digest('hex')
    .slice(0, 12);

  const payload = gzipSync(Buffer.from(JSON.stringify({
    version,
    generatedAt: new Date().toISOString(),
    files: Object.fromEntries(files.map((file) => [file.path, Buffer.from(file.content, 'utf8').toString('base64')])),
  }), 'utf8')).toString('base64');

  const extractor = "const fs=require('fs'),path=require('path'),zlib=require('zlib');let d='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const j=JSON.parse(zlib.gunzipSync(Buffer.from(d.replace(/\\s/g,''),'base64')).toString('utf8'));const root=process.argv[1];for(const p of Object.keys(j.files)){const f=path.join(root,p);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,Buffer.from(j.files[p],'base64'));}fs.chmodSync(path.join(root,'install.mjs'),0o755);fs.chmodSync(path.join(root,'bin','homeops.mjs'),0o755);});";

  const launcher = `#!/usr/bin/env bash
# HOMEOPS 一键安装脚本（自包含；由 homeops ${version} / ${revision} 生成）
# 通过 here-doc 自解压：既可直接保存为文件执行，也支持 curl | bash -s 管道执行。
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "HOMEOPS 安装需要 Node.js >= 24（当前系统未找到 node）" >&2
  exit 1
fi

HOMEOPS_BUNDLE_DIR="\${HOMEOPS_INSTALL_DIR:-$HOME/.homeops/.bundle}"
rm -rf "$HOMEOPS_BUNDLE_DIR"
mkdir -p "$HOMEOPS_BUNDLE_DIR"

node -e ${shellQuote(extractor)} "$HOMEOPS_BUNDLE_DIR" <<'HOMEOPS_BUNDLE_PAYLOAD'
${payload}
HOMEOPS_BUNDLE_PAYLOAD

exec node "$HOMEOPS_BUNDLE_DIR/install.mjs" "$@"
exit 0
`;

  return {
    script: launcher,
    fileCount: files.length,
    byteLength: Buffer.byteLength(launcher, 'utf8'),
    version,
    revision,
  };
}
