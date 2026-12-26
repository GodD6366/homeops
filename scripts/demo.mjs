import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

process.umask(0o077);
const dir = resolve('.data/demo');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const keys = resolve(dir, 'keys.json');
const db = resolve(dir, 'demo.db');
if (['.env', '.env.local', '.env.development', '.env.development.local', '.env.production', '.env.production.local'].some(existsSync))
  throw new Error('演示目录不能包含实例环境文件');
for (const file of [dir, keys, db]) {
  if (existsSync(file) && (realpathSync(file) !== file || (file !== dir && statSync(file).nlink !== 1)))
    throw new Error('拒绝链接目录或文件');
}
if (existsSync(db) && !existsSync(keys)) throw new Error('演示库缺少原密钥，请恢复或移走 .data/demo 后重试');
if (!existsSync(keys)) {
  writeFileSync(keys, JSON.stringify({
    auth: randomBytes(32).toString('hex'),
    encryption: randomBytes(32).toString('base64'),
  }), { flag: 'wx', mode: 0o600 });
}
const secrets = JSON.parse(readFileSync(keys, 'utf8'));
const env = {
  PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR, TZ: 'Asia/Shanghai',
  DATABASE_PROVIDER: 'sqlite', DATABASE_URL: 'file:' + db,
  BETTER_AUTH_SECRET: secrets.auth, CONFIG_ENCRYPTION_KEY: 'demo:' + secrets.encryption,
  BETTER_AUTH_URL: 'http://127.0.0.1:3001', APP_BACKGROUND_JOBS_ENABLED: 'false',
  HOMEOPS_DEMO: '1', NEXT_TELEMETRY_DISABLED: '1',
};
const run = (...args) => execFileSync(process.execPath, args, { env, stdio: 'inherit' });
if (!existsSync(db)) {
  run('node_modules/prisma/build/index.js', 'migrate', 'deploy', '--schema', 'prisma/sqlite/schema.prisma');
  run('--import', 'tsx', 'src/scripts/demo-seed.ts');
}
if (process.argv[2] !== '--seed-only') {
  const check = new DatabaseSync(db, { readOnly: true });
  try {
    const required = ['demo-house', 'demo-interior', 'demo-floorplan', 'demo-network', 'demo-infra', 'demo-widgets'];
    const exists = check.prepare('SELECT 1 FROM app_configs WHERE key=?');
    if (required.some(key => !exists.get(key)) || exists.get('smart-home:site:v1'))
      throw new Error('演示库初始化不完整或包含真实站点，已拒绝启动');
  } finally {
    check.close();
  }
  const args = [process.execPath, 'node_modules/next/dist/bin/next', 'dev', '-H', '127.0.0.1', '-p', '3001'];
  // macOS 演示服务禁止连接外部网络，保留 Next 本地工作进程间的通信。
  if (process.platform === 'darwin') args.unshift('/usr/bin/sandbox-exec', '-p',
    '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))');
  const child = spawn(args[0], args.slice(1), {
    env: { ...env, HOMEOPS_LOCAL_PREVIEW: '1' }, stdio: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('exit', code => { process.exitCode = code ?? 0; });
}
