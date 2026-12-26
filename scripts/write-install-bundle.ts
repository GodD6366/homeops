#!/usr/bin/env node
/**
 * 生成本地可分发的一键安装脚本：dist/install-homeops.sh。
 * 与线上 GET /api/v1/public/install-homeops.sh 使用同一个打包器。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { buildInstallBundleScript } from '@/app/server/homeops-installer/bundle.server';

async function main(): Promise<void> {
  const bundle = await buildInstallBundleScript();
  const distDir = resolve(process.cwd(), 'dist');
  await mkdir(distDir, { recursive: true });
  const target = join(distDir, 'install-homeops.sh');
  await writeFile(target, bundle.script, { encoding: 'utf8', mode: 0o755 });
  console.log(`已生成 ${target}（${bundle.fileCount} 个文件，${bundle.byteLength} 字节，v${bundle.version}，rev ${bundle.revision}）`);
  console.log('分发示例：');
  console.log('  scp dist/install-homeops.sh user@host:/tmp/');
  console.log('  ssh user@host "bash /tmp/install-homeops.sh --api-url https://api.example.com --token <TOKEN>"');
}

void main().catch((error) => {
  console.error('生成安装脚本失败:', error);
  process.exitCode = 1;
});
