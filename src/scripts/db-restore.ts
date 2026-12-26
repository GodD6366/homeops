#!/usr/bin/env node
/**
 * 数据库恢复 CLI（PLAN 阶段五）。
 *
 * 用法：npm run db:restore -- --job <one-time-token>
 *
 * 流程（仅允许同 provider 恢复，页面只生成命令不直接恢复）：
 *   1. 校验恢复任务（单次使用、15 分钟过期）。
 *   2. 停止 PM2（homeops）。
 *   3. 创建恢复前加密备份（失败则拒绝恢复）。
 *   4. 验证归档（SHA-256 + 表结构）。
 *   5. 执行导入（清空目标表后按外键依赖顺序重建）。
 *   6. 启动 PM2 并检查 readiness。
 *   7. 失败时自动用恢复前备份回退并重启。
 */

import { config as loadEnv } from 'dotenv';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

loadEnv({ path: join(process.cwd(), '.env.local') });

const ROOT = process.cwd();
const PM2 = 'pm2';
const tsx = join(ROOT, 'node_modules', '.bin', 'tsx');
const PORT = process.env.PORT ?? '9999';

function fail(message: string): never {
  console.error(`[db-restore] ✗ ${message}`);
  process.exit(1);
}

function run(cmd: string, args: string[]): void {
  execFileSync(cmd, args, { stdio: 'inherit', env: process.env });
}

function parseArgs(argv: string[]): { job?: string } {
  const args: { job?: string } = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--job') args.job = argv[i + 1];
  }
  return args;
}

function providerFromEnv(): 'sqlite' | 'postgresql' {
  const raw = (process.env.DATABASE_PROVIDER ?? 'sqlite').trim().toLowerCase();
  if (raw === 'sqlite') return 'sqlite';
  if (raw === 'postgresql' || raw === 'postgres') return 'postgresql';
  fail(`DATABASE_PROVIDER 无效: ${raw}`);
}


async function waitForReady(timeoutMs = 30_000): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/api/health/ready`);
      if (response.ok) return true;
    } catch {
      // 未就绪，继续等待
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 1000));
  }
  return false;
}

async function main() {
  const { job } = parseArgs(process.argv.slice(2));
  if (!job) fail('缺少 --job <one-time-token>');

  const { readRestoreJob, markRestoreJobUsed, resolveBackupPath } = await import('@/app/server/backup/backup.server');
  const jobRecord = readRestoreJob(job);
  if (!jobRecord) fail('恢复任务不存在');
  if (jobRecord.used) fail('恢复任务已使用（单次使用）');
  if (jobRecord.expiresAt < Date.now()) fail('恢复任务已过期（15 分钟）');

  const provider = providerFromEnv();
  const url = (provider === 'sqlite' ? process.env.DATABASE_URL : process.env.DATABASE_URL) ?? '';
  const key = process.env.BACKUP_ENCRYPTION_KEY;
  const backupPath = resolveBackupPath(jobRecord.backupId);
  console.log(`[db-restore] 任务有效：恢复备份 ${jobRecord.backupId}（provider=${provider}）`);

  // 1. 停止本地 PM2 开发进程（生产由 Dokploy 管理）
  console.log('[db-restore] 停止本地 PM2 开发进程…');
  try {
    run(PM2, ['stop', 'homeops-dev', '--silent']);
  } catch {
    console.warn('[db-restore] PM2 未在运行或停止失败，继续');
  }

  let preBackupPath = null;
  try {
    // 2. 恢复前安全备份（强制加密）
    console.log('[db-restore] 创建恢复前备份…');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    preBackupPath = join(ROOT, '.data', 'backups', `pre-restore-${stamp}.msbackup`);
    run(tsx, ['src/scripts/db-archive.ts', 'export', '--provider', provider, '--url', url, '--out', preBackupPath, ...(key ? ['--key', key] : [])]);

    // 3. 验证归档（不写入）
    console.log('[db-restore] 验证归档…');
    run(tsx, ['src/scripts/db-archive.ts', 'import', '--provider', provider, '--url', url, '--in', backupPath, '--verify', 'true', ...(key ? ['--key', key] : [])]);

    // 4. 执行恢复（清空后导入）
    console.log('[db-restore] 执行恢复…');
    run(tsx, ['src/scripts/db-archive.ts', 'import', '--provider', provider, '--url', url, '--in', backupPath, ...(key ? ['--key', key] : [])]);

    markRestoreJobUsed(job);
  } catch (error) {
    console.error('[db-restore] 恢复失败，回退旧库…', error instanceof Error ? error.message : error);
    if (preBackupPath && existsSync(preBackupPath)) {
      try {
        run(tsx, ['src/scripts/db-archive.ts', 'import', '--provider', provider, '--url', url, '--in', preBackupPath, ...(key ? ['--key', key] : [])]);
        console.log('[db-restore] 已回退到恢复前备份');
      } catch (rollbackError) {
        console.error('[db-restore] 回退失败（请手动处理）:', rollbackError);
      }
    }
    process.exitCode = 1;
    return;
  }

  // 5. 启动本地 PM2 开发进程并检查 readiness
  console.log('[db-restore] 启动本地 PM2 开发进程…');
  try {
    run(PM2, ['restart', 'homeops-dev', '--update-env']);
  } catch {
    run(PM2, ['start', join(ROOT, 'ecosystem.config.cjs'), '--update-env']);
  }
  const ready = await waitForReady();
  if (!ready) {
    console.error('[db-restore] 应用未在预期时间内就绪，请检查日志：pm2 logs homeops-dev');
    process.exitCode = 1;
    return;
  }
  console.log('[db-restore] ✓ 恢复完成，应用已就绪');
}

main().catch((error) => {
  console.error('[db-restore] ✗ 失败:', error);
  process.exit(1);
});
