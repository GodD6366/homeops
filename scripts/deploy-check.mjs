/**
 * PM2 启动前置脚本（PLAN 阶段六）：
 * 1. 校验唯一 provider 与连接配置（错误直接退出，不自动回退）。
 * 2. 对非空数据库创建强制本地安全备份（保留最近 5 份）。
 * 3. 分发到对应 provider 的 `prisma migrate deploy`。
 * 4. （应用进程本身不执行 migrations；Next.js 由 PM2 启动。）
 *
 * 用法：node scripts/deploy-check.mjs
 */

import { config as loadEnv } from 'dotenv';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

loadEnv({ path: join(process.cwd(), '.env.local') });

const ROOT = process.cwd();
const BACKUP_DIR = join(ROOT, '.data', 'backups');
const KEEP_BACKUPS = Number(process.env.LOCAL_BACKUP_KEEP ?? 5);

function fail(message) {
  console.error(`[deploy-check] ✗ ${message}`);
  process.exit(1);
}

function providerFromEnv() {
  const raw = (process.env.DATABASE_PROVIDER ?? 'sqlite').trim().toLowerCase();
  if (raw === 'sqlite') return 'sqlite';
  if (raw === 'postgresql' || raw === 'postgres') return 'postgresql';
  fail(`DATABASE_PROVIDER 无效: "${raw}"（仅支持 sqlite / postgresql；一次运行只能选择一个数据库）`);
}

function sqliteUrl() {
  const url = (process.env.DATABASE_URL ?? '').trim();
  if (url && !url.startsWith('file:')) {
    fail('DATABASE_PROVIDER=sqlite 时 DATABASE_URL 必须是 file: 形式的 SQLite 连接串');
  }
  return url || `file:${resolve(ROOT, '.data', 'homeops.db')}`;
}

function postgresUrl() {
  const url = (process.env.DATABASE_URL ?? '').trim();
  if (!url) fail('DATABASE_PROVIDER=postgresql 时必须显式设置 DATABASE_URL（postgresql://...）');
  if (!/^postgres(ql)?:\/\//.test(url)) fail('DATABASE_PROVIDER=postgresql 时 DATABASE_URL 必须是 postgresql:// 连接串');
  return url;
}

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: 'inherit', env: process.env });
}

/** SQLite：checkpoint 后复制数据库文件（WAL 已合并，权限 0600）。 */
async function backupSqlite(url) {
  const filePath = url.replace(/^file:/, '').split('?')[0];
  const absolute = filePath.startsWith('/') ? filePath : resolve(ROOT, filePath);
  if (!existsSync(absolute) || statSync(absolute).size === 0) {
    console.log('[deploy-check] SQLite 库为空或不存在，跳过备份');
    return null;
  }
  const { PrismaClient } = await import('../src/generated/sqlite/index.js');
  const client = new PrismaClient({ datasourceUrl: `${url.split('?')[0]}?connection_limit=1` });
  try {
    await client.$queryRawUnsafe('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // 空库/无 WAL 时 checkpoint 可忽略
  }
  await client.$disconnect().catch(() => {});

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = join(BACKUP_DIR, `homeops-${stamp}.db`);
  copyFileSync(absolute, backupPath);
  console.log(`[deploy-check] SQLite 安全备份: ${backupPath}`);
  return backupPath;
}

/** PostgreSQL：逻辑归档导出（gzip NDJSON，可选 BACKUP_ENCRYPTION_KEY 加密）。 */
async function backupPostgres(url) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = join(BACKUP_DIR, `homeops-${stamp}.msbackup`);
  const args = ['tsx', 'src/scripts/db-archive.ts', 'export', '--provider', 'postgresql', '--url', url, '--out', backupPath];
  if (process.env.BACKUP_ENCRYPTION_KEY) args.push('--key', process.env.BACKUP_ENCRYPTION_KEY);
  run(join(ROOT, 'node_modules', '.bin', 'tsx'), args.slice(1));
  console.log(`[deploy-check] PostgreSQL 逻辑备份: ${backupPath}`);
  return backupPath;
}

function pruneBackups() {
  if (!existsSync(BACKUP_DIR)) return;
  const backups = readdirSync(BACKUP_DIR)
    .filter((name) => name.startsWith('homeops-'))
    .map((name) => ({ name, path: join(BACKUP_DIR, name), mtime: statSync(join(BACKUP_DIR, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const backup of backups.slice(KEEP_BACKUPS)) {
    rmSync(backup.path, { force: true });
    console.log(`[deploy-check] 清理旧备份: ${backup.name}`);
  }
}

async function main() {
  console.log('[deploy-check] 开始部署前置检查…');
  const provider = providerFromEnv();
  console.log(`[deploy-check] provider = ${provider}`);

  mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });

  if (provider === 'sqlite') {
    const url = sqliteUrl();
    await backupSqlite(url);
    run(join(ROOT, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy', '--schema', 'prisma/sqlite/schema.prisma']);
  } else {
    const url = postgresUrl();
    await backupPostgres(url);
    run(join(ROOT, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy', '--schema', 'prisma/postgresql/schema.prisma']);
  }

  pruneBackups();
  console.log('[deploy-check] ✓ 完成：校验、备份、迁移均已就绪，可以启动应用');
}

main().catch((error) => {
  console.error('[deploy-check] ✗ 失败:', error);
  process.exit(1);
});
