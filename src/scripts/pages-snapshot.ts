import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Generate public read models exclusively from the synthetic seed in a disposable SQLite database. */
export function pagesSnapshot() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'homeops-pages-')));
  try {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/pages/snapshot.mjs', dir], {
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        TZ: 'Asia/Shanghai',
        NODE_ENV: 'development',
        HOMEOPS_DEMO: '1',
        HOMEOPS_LOCAL_PREVIEW: '1',
        DATABASE_PROVIDER: 'sqlite',
        DATABASE_URL: 'file:' + join(dir, '.data/demo/demo.db'),
        BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
        CONFIG_ENCRYPTION_KEY: 'demo:' + randomBytes(32).toString('base64'),
        BETTER_AUTH_URL: 'http://127.0.0.1:3001',
        APP_BACKGROUND_JOBS_ENABLED: 'false',
      },
    });
    return JSON.parse(readFileSync(join(dir, 'data.json'), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
