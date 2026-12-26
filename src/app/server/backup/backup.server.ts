import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveDatabaseProvider, resolvePostgresUrl, resolveSqliteUrl } from '@/app/server/database';
import { getRepositories } from '@/app/server/repositories';

/**
 * 备份服务（PLAN 阶段五）：
 * - 所有备份强制使用 BACKUP_ENCRYPTION_KEY 加密（.msbackup 逻辑归档，AES-256-GCM）。
 * - 本地备份目录 .data/backups/（0700），文件 0600；默认保留最近 30 份。
 * - 同一字节文件可上传所有目标（SMB/WebDAV 见 targets/）。
 */

export interface LocalBackupInfo {
  id: string;
  path: string;
  sizeBytes: number;
  createdAt: number;
}

export function getBackupDir(): string {
  return join(process.cwd(), '.data', 'backups');
}

export function ensureBackupDir(): void {
  mkdirSync(getBackupDir(), { recursive: true, mode: 0o700 });
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** 创建加密逻辑归档备份（强制 BACKUP_ENCRYPTION_KEY）。 */
export async function createLocalBackup(): Promise<LocalBackupInfo> {
  const key = process.env.BACKUP_ENCRYPTION_KEY;
  if (!key) {
    throw new Error('未配置 BACKUP_ENCRYPTION_KEY：所有备份强制加密，禁止明文备份');
  }
  const provider = resolveDatabaseProvider();
  const url = provider === 'sqlite' ? resolveSqliteUrl() : resolvePostgresUrl();
  ensureBackupDir();
  const out = join(getBackupDir(), `homeops-${stamp()}.msbackup`);

  const tsxBin = join(process.cwd(), 'node_modules', '.bin', 'tsx');
  execFileSync(tsxBin, [
    'src/scripts/db-archive.ts',
    'export',
    '--provider', provider,
    '--url', url,
    '--out', out,
    '--key', key,
  ], { stdio: 'pipe', env: process.env });

  const stat = statSync(out);
  return {
    id: out.split('/').pop()!.replace(/\.msbackup$/, ''),
    path: out,
    sizeBytes: stat.size,
    createdAt: stat.mtimeMs,
  };
}

/** 列出本地加密备份（.msbackup）。 */
export function listLocalBackups(): LocalBackupInfo[] {
  const dir = getBackupDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.msbackup'))
    .map((name) => {
      const path = join(dir, name);
      const stat = statSync(path);
      return {
        id: name.replace(/\.msbackup$/, ''),
        path,
        sizeBytes: stat.size,
        createdAt: stat.mtimeMs,
      };
    })
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function getLocalBackup(id: string): LocalBackupInfo | null {
  if (!/^homeops-[A-Za-z0-9-]+$/.test(id)) return null;
  const path = join(getBackupDir(), `${id}.msbackup`);
  if (!existsSync(path)) return null;
  const stat = statSync(path);
  return { id, path, sizeBytes: stat.size, createdAt: stat.mtimeMs };
}

const RETENTION_KEY = 'backup:retain_count';
const DEFAULT_RETAIN = 30;

/**
 * 读取保留版本数：DB（UI 可改）优先，BACKUP_RETAIN_COUNT 环境变量兜底，默认 30。
 * 合法范围 1-100。
 */
export async function getRetainCount(): Promise<number> {
  const row = await getRepositories().appConfig.getJson(RETENTION_KEY);
  if (typeof row === 'number' && Number.isInteger(row) && row >= 1 && row <= 100) return row;
  const env = Number(process.env.BACKUP_RETAIN_COUNT);
  if (Number.isInteger(env) && env >= 1 && env <= 100) return env;
  return DEFAULT_RETAIN;
}

/** 保存保留版本数到 DB。 */
export async function saveRetainCount(count: number): Promise<void> {
  await getRepositories().appConfig.upsertJson(RETENTION_KEY, count);
}

/** 保留最近 keep 份，删除更旧的（只删本项目命名规则下的对象）。 */
export function pruneLocalBackups(keep = DEFAULT_RETAIN): void {
  const backups = listLocalBackups();
  for (const backup of backups.slice(keep)) {
    rmSync(backup.path, { force: true });
  }
}

/** 删除指定本地备份；getLocalBackup 已校验 id 格式（防路径穿越）与存在性。 */
export function deleteLocalBackup(id: string): { ok: boolean; message: string } {
  const backup = getLocalBackup(id);
  if (!backup) return { ok: false, message: '备份不存在' };
  rmSync(backup.path, { force: true });
  return { ok: true, message: '备份已删除' };
}

/** 恢复任务：单次使用、15 分钟过期、0600。 */
export interface RestoreJob {
  backupId: string;
  expiresAt: number;
  used: boolean;
}

export function getRestoreJobsDir(): string {
  return join(process.cwd(), '.data', 'restore-jobs');
}

export function createRestoreJob(backupId: string): { jobToken: string; command: string } {
  const backup = getLocalBackup(backupId);
  if (!backup) throw new Error('备份不存在');
  ensureBackupDir();
  mkdirSync(getRestoreJobsDir(), { recursive: true, mode: 0o700 });

  const jobToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const job: RestoreJob = { backupId, expiresAt: Date.now() + 15 * 60_000, used: false };
  const jobPath = join(getRestoreJobsDir(), `${jobToken}.json`);
  writeFileSync(jobPath, JSON.stringify(job), { mode: 0o600 });
  chmodSync(jobPath, 0o600);
  return { jobToken, command: `npm run db:restore -- --job ${jobToken}` };
}

export function readRestoreJob(jobToken: string): RestoreJob | null {
  if (!/^[a-z0-9-]+$/.test(jobToken)) return null;
  const jobPath = join(getRestoreJobsDir(), `${jobToken}.json`);
  if (!existsSync(jobPath)) return null;
  try {
    return JSON.parse(readFileSync(jobPath, 'utf8')) as RestoreJob;
  } catch {
    return null;
  }
}

export function markRestoreJobUsed(jobToken: string): void {
  const jobPath = join(getRestoreJobsDir(), `${jobToken}.json`);
  const job = readRestoreJob(jobToken);
  if (job) writeFileSync(jobPath, JSON.stringify({ ...job, used: true }));
}

export function resolveBackupPath(backupId: string): string {
  const backup = getLocalBackup(backupId);
  if (!backup) throw new Error(`备份不存在: ${backupId}`);
  return backup.path;
}
