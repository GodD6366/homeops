import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { PrismaClient as PostgresPrismaClient } from '@/generated/postgresql';
import { PrismaClient as SqlitePrismaClient } from '@/generated/sqlite';

import type { DatabaseClient } from '@/app/server/repositories/types';

/**
 * 运行时数据库工厂。
 *
 * 约束（见 PLAN.md 阶段一）：
 * - 一次运行只能选择一个数据库：DATABASE_PROVIDER=sqlite（默认）或 postgresql。
 * - PostgreSQL 模式必须显式设置对应的 DATABASE_URL；配置错误直接抛错，不自动回退。
 * - SQLite 默认位于 <cwd>/.data/homeops.db（目录 0700、文件 0600），
 *   启用 foreign_keys、WAL、busy_timeout 与 synchronous=NORMAL。
 * - 双 Prisma Client 只是构建产物：运行时只实例化选中的 Client，不双写、不自动同步。
 */

export type DatabaseProvider = 'sqlite' | 'postgresql';

const globalForDatabase = globalThis as unknown as {
  __homeopsDatabase?: { client: DatabaseClient; ready: Promise<void> };
};

/** 解析并校验 DATABASE_PROVIDER，非法值直接抛错。 */
export function resolveDatabaseProvider(): DatabaseProvider {
  const raw = (process.env.DATABASE_PROVIDER ?? 'sqlite').trim().toLowerCase();
  if (raw === 'sqlite') return 'sqlite';
  if (raw === 'postgresql' || raw === 'postgres') return 'postgresql';
  throw new Error(
    `DATABASE_PROVIDER 无效: "${raw}"（仅支持 sqlite / postgresql；一次运行只能选择一个数据库）`,
  );
}

/** SQLite 默认连接串：<cwd>/.data/homeops.db（相对路径归一化为绝对路径，固定连接数=1） */
export function resolveSqliteUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url !== undefined && url.trim() !== '') {
    const trimmed = url.trim();
    if (!trimmed.startsWith('file:')) {
      throw new Error(
        'DATABASE_PROVIDER=sqlite 时 DATABASE_URL 必须是 file: 形式的 SQLite 连接串（如 file:/绝对路径/.data/homeops.db）',
      );
    }
    return normalizeSqliteFileUrl(trimmed);
  }
  return `file:${resolve(process.cwd(), '.data', 'homeops.db')}?connection_limit=1`;
}

/** 将相对 file: 路径归一化为绝对路径（避免按 schema 目录解析的歧义），并固定单连接。 */
function normalizeSqliteFileUrl(url: string): string {
  const [head, ...queryParts] = url.split('?');
  const filePath = head.slice('file:'.length);
  const absolute = filePath.startsWith('/')
    ? filePath
    : resolve(process.cwd(), filePath);
  const query = queryParts.length > 0 ? queryParts.join('?') : 'connection_limit=1';
  return `file:${absolute}?${query}`;
}

/** PostgreSQL 模式：必须显式提供 postgresql:// 连接串。 */
export function resolvePostgresUrl(): string {
  const url = (process.env.DATABASE_URL ?? '').trim();
  if (!url) {
    throw new Error(
      'DATABASE_PROVIDER=postgresql 时必须显式设置 DATABASE_URL（postgresql://...），配置错误直接启动失败，不自动回退',
    );
  }
  if (!/^postgres(ql)?:\/\//.test(url)) {
    throw new Error(
      `DATABASE_PROVIDER=postgresql 时 DATABASE_URL 必须是 postgresql:// 连接串，当前值不是合法的 PostgreSQL URL`,
    );
  }
  return url;
}

function ensureSqliteFilePermissions(url: string): void {
  const match = /^file:(.+)$/.exec(url);
  const filePath = match ? match[1].split('?')[0] : null;
  if (!filePath) return;
  const absolute = filePath.startsWith('/') ? filePath : resolve(process.cwd(), filePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  try {
    chmodSync(absolute, 0o600);
  } catch {
    // 数据库文件可能尚未创建（首次启动），连接成功后再设置权限。
  }
}

export async function configureSqlitePragmas(client: SqlitePrismaClient): Promise<void> {
  // WAL 模式持久化到数据库文件；synchronous/busy_timeout/foreign_keys 按连接生效，
  // 单进程固定连接数下等效于全局配置。
  // 注意：部分 PRAGMA 会返回结果行，必须使用 $queryRawUnsafe。
  await client.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
  await client.$queryRawUnsafe('PRAGMA synchronous = NORMAL;');
  await client.$queryRawUnsafe('PRAGMA busy_timeout = 5000;');
  await client.$queryRawUnsafe('PRAGMA foreign_keys = ON;');
}

/** 获取当前进程唯一的数据库客户端（按 DATABASE_PROVIDER 选择）。 */
export function getDatabase(): DatabaseClient {
  const existing = globalForDatabase.__homeopsDatabase;
  if (existing) return existing.client;

  const provider = resolveDatabaseProvider();
  let client: DatabaseClient;
  let ready: Promise<void>;
  if (provider === 'sqlite') {
    const url = resolveSqliteUrl();
    ensureSqliteFilePermissions(url);
    const sqliteClient = new SqlitePrismaClient({ datasourceUrl: url });
    ready = sqliteClient
      .$connect()
      .then(() => configureSqlitePragmas(sqliteClient))
      .then(() => {
        try {
          chmodSync(url.replace(/^file:/, '').split('?')[0], 0o600);
        } catch {
          // 文件权限设置失败不阻塞启动。
        }
      });
    client = sqliteClient as unknown as DatabaseClient;
  } else {
    const url = resolvePostgresUrl();
    const pgClient = new PostgresPrismaClient({ datasourceUrl: url });
    ready = pgClient.$connect();
    client = pgClient as unknown as DatabaseClient;
  }

  globalForDatabase.__homeopsDatabase = { client, ready };
  return client;
}

/**
 * 等待数据库连接与初始化（SQLite pragma）完成。
 * 由 instrumentation 在服务器启动时调用：失败则启动失败，不留半初始化状态。
 */
export async function initializeDatabase(): Promise<void> {
  getDatabase();
  await globalForDatabase.__homeopsDatabase!.ready;
}
