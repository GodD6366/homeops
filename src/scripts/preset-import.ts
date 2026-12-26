#!/usr/bin/env tsx
/**
 * 私有部署参数导入 CLI（PLAN 阶段三）。
 *
 * 读取 gitignored、0600 的 `.config/preset.local.json`，一次性 merge/replace 导入数据库：
 *   {
 *     "env": { "IKUAI_URL": "...", "IKUAI_TOKEN": "..." },
 *     "features": { "netdash": true }
 *   }
 *
 * 用法：
 *   tsx src/scripts/preset-import.ts --mode merge    # 默认：合并（数据库覆盖优先）
 *   tsx src/scripts/preset-import.ts --mode replace  # 整体替换
 */

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { initializeDatabase } from '@/app/server/database';
import { getRepositories } from '@/app/server/repositories';
import { updateAppSetting, updateAppFeature } from '@/app/server/app-config.server';
import { setFeatureEnabled } from '@/app/server/features/features.server';

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      args[argv[i].slice(2)] = argv[i + 1] ?? '';
      i += 1;
    }
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const mode = args.mode === 'replace' ? 'replace' : 'merge';
  const presetPath = resolve(process.cwd(), '.config', 'preset.local.json');

  let raw: string;
  try {
    statSync(presetPath);
    raw = readFileSync(presetPath, 'utf8');
  } catch {
    console.error(`preset 文件不存在: ${presetPath}`);
    process.exit(1);
  }
  const stat = statSync(presetPath);
  if (stat.mode & 0o077) {
    console.error(`[安全] ${presetPath} 权限应为 0600（当前 0${(stat.mode & 0o777).toString(8)}），请先修正后重试`);
    process.exit(1);
  }

  const preset = JSON.parse(raw) as { env?: Record<string, unknown>; features?: Record<string, boolean> };

  await initializeDatabase();
  const repositories = getRepositories();

  if (mode === 'replace') {
    console.log('[preset] replace 模式：先清空现有配置与功能开关');
    await repositories.appConfig.delete('runtime-settings');
    await repositories.appConfig.delete('feature-flags');
  }

  let envCount = 0;
  for (const [key, value] of Object.entries(preset.env ?? {})) {
    await updateAppSetting(key, value).catch((error) => {
      console.warn(`[preset] 跳过 ${key}: ${error instanceof Error ? error.message : error}`);
    });
    envCount += 1;
  }

  let featureCount = 0;
  for (const [key, enabled] of Object.entries(preset.features ?? {})) {
    if (typeof enabled !== 'boolean') continue;
    await updateAppFeature(key, enabled).catch(async () => {
      await setFeatureEnabled(key as never, enabled).catch(() => {});
    });
    featureCount += 1;
  }

  console.log(`[preset] 完成（mode=${mode}）：env ${envCount} 项，features ${featureCount} 项`);
}

main().catch((error) => {
  console.error('[preset] 失败:', error);
  process.exit(1);
});
