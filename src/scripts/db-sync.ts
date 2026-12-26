import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';

import { config as loadEnv } from 'dotenv';

import { PrismaClient as PostgresPrismaClient } from '@/generated/postgresql';
import { PrismaClient as SqlitePrismaClient } from '@/generated/sqlite';
import {
  readSnapshot,
  replacePostgresSnapshot,
  summarizeSnapshot,
  type SyncTransaction,
} from '@/scripts/db-sync-core';

interface SyncState {
  status: 'disabled' | 'running' | 'success' | 'error';
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  nextRunAt?: string;
  source?: Record<string, { count: number; sha256: string }>;
  error?: string;
}

const projectRoot = process.cwd();
loadEnv({ path: resolve(projectRoot, '.env.local'), override: false, quiet: true });

function resolvePath(value: string): string {
  return isAbsolute(value) ? value : resolve(projectRoot, value);
}

async function loadPostgresUrl(envFile: string): Promise<string> {
  const values = parseEnv(await readFile(resolvePath(envFile), 'utf8'));
  const url = process.env.POSTGRES_SYNC_DATABASE_URL ?? values.DATABASE_URL;
  if (!url) throw new Error(`PostgreSQL 环境文件 ${envFile} 缺少 DATABASE_URL`);
  const parsedUrl = new URL(url);
  parsedUrl.searchParams.set('schema', process.env.POSTGRES_SYNC_SCHEMA ?? 'homeops');
  return parsedUrl.toString();
}

function getSourceUrl(): string {
  if ((process.env.DATABASE_PROVIDER ?? 'sqlite') !== 'sqlite') {
    throw new Error('异步同步仅允许在 DATABASE_PROVIDER=sqlite 时运行');
  }
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith('file:')) throw new Error('SQLite 主库 DATABASE_URL 必须是 file: URL');
  return url;
}

async function writeState(path: string, state: SyncState): Promise<void> {
  const absolutePath = resolvePath(path);
  await mkdir(dirname(absolutePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${absolutePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporaryPath, 0o600);
  await rename(temporaryPath, absolutePath);
  await chmod(absolutePath, 0o600);
}

async function synchronizeOnce(stateFile: string): Promise<void> {
  const startedAt = new Date();
  await writeState(stateFile, { status: 'running', startedAt: startedAt.toISOString() });

  const sqlite = new SqlitePrismaClient({ datasourceUrl: getSourceUrl() });
  const postgres = new PostgresPrismaClient({
    datasourceUrl: await loadPostgresUrl(process.env.POSTGRES_SYNC_ENV_FILE ?? '.env.local.postgres.bak'),
  });

  try {
    const snapshot = await sqlite.$transaction(
      (transaction) => readSnapshot(transaction as unknown as SyncTransaction),
      { maxWait: 10_000, timeout: 120_000 },
    );
    const source = summarizeSnapshot(snapshot);
    await postgres.$transaction(
      (transaction) => replacePostgresSnapshot(transaction as unknown as SyncTransaction, snapshot),
      { maxWait: 10_000, timeout: 120_000 },
    );

    const completedAt = new Date();
    await writeState(stateFile, {
      status: 'success',
      startedAt: startedAt.toISOString(),
      completedAt: completedAt.toISOString(),
      durationMs: completedAt.getTime() - startedAt.getTime(),
      source,
    });
    console.info(`[db-sync] 同步完成，共 ${Object.values(source).reduce((sum, table) => sum + table.count, 0)} 行`);
  } finally {
    await Promise.allSettled([sqlite.$disconnect(), postgres.$disconnect()]);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForNextRun(milliseconds: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const finish = () => {
      clearTimeout(timer);
      process.off('SIGINT', finish);
      process.off('SIGTERM', finish);
      resolveDelay();
    };
    const timer = setTimeout(finish, milliseconds);
    process.once('SIGINT', finish);
    process.once('SIGTERM', finish);
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { watch: { type: 'boolean', default: false } },
    allowPositionals: false,
  });
  const stateFile = process.env.POSTGRES_SYNC_STATE_FILE ?? '.data/postgresql-sync-state.json';
  const intervalSeconds = Number(process.env.POSTGRES_SYNC_INTERVAL_SECONDS ?? '300');
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 30) {
    throw new Error('POSTGRES_SYNC_INTERVAL_SECONDS 必须是不小于 30 的数字');
  }

  let isStopping = false;
  const stop = () => { isStopping = true; };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  do {
    if (process.env.POSTGRES_SYNC_ENABLED !== 'true') {
      await writeState(stateFile, { status: 'disabled' });
      if (!values.watch) return;
    } else {
      try {
        await synchronizeOnce(stateFile);
      } catch (error) {
        console.error('[db-sync] 同步失败:', error);
        await writeState(stateFile, {
          status: 'error',
          completedAt: new Date().toISOString(),
          error: errorMessage(error),
        });
        if (!values.watch) throw error;
      }
    }

    if (!values.watch || isStopping) break;
    const nextRunAt = new Date(Date.now() + intervalSeconds * 1000);
    await waitForNextRun(intervalSeconds * 1000);
    if (!isStopping) console.info(`[db-sync] 开始下一轮，计划时间 ${nextRunAt.toISOString()}`);
  } while (!isStopping);
}

main().catch((error) => {
  console.error('[db-sync] 进程退出:', errorMessage(error));
  process.exitCode = 1;
});
