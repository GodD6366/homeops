import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 新实例专用。已有配置、演示模式及外部数据库均交由维护者显式迁移。
process.umask(0o077);
const dir = resolve('.data');
const db = resolve(dir, 'homeops.db');
const envFiles = ['.env', '.env.local', '.env.development', '.env.development.local', '.env.production', '.env.production.local'];
if (envFiles.some(existsSync) || existsSync(db) || process.env.DATABASE_URL ||
    process.env.HOMEOPS_DEMO || process.env.HOMEOPS_LOCAL_PREVIEW ||
    (process.env.DATABASE_PROVIDER && process.env.DATABASE_PROVIDER !== 'sqlite')) {
  throw new Error('检测到现有实例或外部配置，已停止初始化。已有实例按 README 执行对应迁移。');
}
mkdirSync(dir, { recursive: true, mode: 0o700 });
if (realpathSync(dir) !== dir) throw new Error('请使用独立的数据目录');
writeFileSync('.env.local', [
  'DATABASE_PROVIDER=sqlite',
  'BETTER_AUTH_URL=http://127.0.0.1:3000',
  'BETTER_AUTH_SECRET=' + randomBytes(32).toString('hex'),
  'CONFIG_ENCRYPTION_KEY=main:' + randomBytes(32).toString('base64'),
  'APP_BACKGROUND_JOBS_ENABLED=false',
  '',
].join('\n'), { flag: 'wx', mode: 0o600 });
execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', 'prisma/sqlite/schema.prisma'], {
  env: { ...process.env, DATABASE_PROVIDER: 'sqlite', DATABASE_URL: 'file:' + db }, stdio: 'inherit',
});
console.info('空库初始化成功。妥善备份 .env.local，运行 pnpm dev:local 后访问 http://127.0.0.1:3000/setup');
