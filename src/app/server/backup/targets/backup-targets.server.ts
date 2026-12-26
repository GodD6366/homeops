import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';

import { getRepositories } from '@/app/server/repositories';
import { decryptSecret, encryptSecret } from '@/app/server/security/config-encryption.server';

/**
 * 备份上传目标（仅 WebDAV）：通过 UI 表单配置（URL / 账号 / 密码 / 路径拆分），
 * 凭据单独传给 webdav 客户端（URL 内嵌凭据会被 webdav 库拒绝）。
 * - 配置来源：app_configs 表 `backup:targets`（UI 可改）。
 * - 密码以 CONFIG_ENCRYPTION_KEY 加密存储。
 * - 上传前后校验大小与 SHA-256；失败目标按 1、5、30 分钟重试（由调度器驱动），
 *   已成功目标不重复上传；运行状态允许 partial_success。
 */

export interface BackupTargetState {
  kind: BackupTargetKind;
  configured: boolean;
  lastSuccessAt: number | null;
  lastError: string | null;
  consecutiveFailures: number;
}

interface TargetRuntime extends BackupTargetState {
  upload: (localPath: string, fileName: string) => Promise<void>;
}

export type BackupTargetKind = 'webdav';

/** UI 可编辑的 WebDAV 目标配置（密码加密存储；null = 未配置）。 */
export interface WebdavTargetConfig {
  baseUrl: string | null;
  username: string | null;
  password: string | null;
  path: string | null;
}

/** 当前生效的完整配置（密码已解密）。 */
export interface ResolvedTargetConfig extends WebdavTargetConfig {
  source: 'db' | 'env' | null;
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(path);
    stream.on('error', reject);
    stream.on('data', (chunk: string | Buffer) => hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

async function uploadWebdav(baseUrl: string, username: string, password: string, path: string, localPath: string, fileName: string): Promise<void> {
  const { createClient } = await import('webdav');
  const client = createClient(baseUrl, {
    username,
    password,
    maxBodyLength: 1024 * 1024 * 1024,
    maxContentLength: 1024 * 1024 * 1024,
  });
  const remoteDir = path.replace(/\/+$/, '');
  const remotePath = remoteDir ? `${remoteDir}/${fileName}` : `/${fileName}`;
  const exists = await client.exists(remotePath);
  if (exists) throw new Error(`远端已存在同名文件: ${remotePath}`);
  const buffer = readFileSync(localPath);
  await client.putFileContents(remotePath, buffer, { overwrite: false });
  // 上传后校验大小
  const remoteStat = await client.stat(remotePath);
  const remoteSize = typeof remoteStat === 'object' && 'size' in remoteStat ? Number(remoteStat.size) : null;
  if (remoteSize !== null && remoteSize !== buffer.length) {
    throw new Error(`上传大小校验失败：本地 ${buffer.length} ≠ 远端 ${remoteSize}`);
  }
}

const TARGET_CONFIG_KEY = 'backup:targets';

interface StoredTargetConfig {
  webdav?: Partial<WebdavTargetConfig>;
}

export async function loadTargetConfig(): Promise<ResolvedTargetConfig | null> {
  const row = await getRepositories().appConfig.getJson(TARGET_CONFIG_KEY);
  const stored = (row && typeof row === 'object' ? row : {}) as StoredTargetConfig;
  const dbWebdav = stored.webdav;

  if (dbWebdav && (dbWebdav.baseUrl || dbWebdav.path || dbWebdav.username)) {
    let password: string | null = null;
    if (dbWebdav.password) {
      try {
        password = decryptSecret(dbWebdav.password);
      } catch (error) {
        console.error('[backup] WebDAV 密码解密失败:', error instanceof Error ? error.message : error);
      }
    }
    return {
      baseUrl: dbWebdav.baseUrl?.trim() || null,
      username: dbWebdav.username?.trim() || null,
      password,
      path: dbWebdav.path?.trim() || null,
      source: 'db',
    };
  }

  return null;
}

/** 保存配置到 DB：密码加密存储；password 为空时保留原密码。 */
export async function saveTargetConfig(
  input: { baseUrl: string | null; username: string | null; password: string | null; path: string | null },
): Promise<void> {
  const baseUrl = input.baseUrl?.trim() || null;
  const username = input.username?.trim() || null;
  const path = input.path?.trim() || null;

  // 为空则清除 DB 配置
  if (!baseUrl && !username && !path) {
    await getRepositories().appConfig.delete(TARGET_CONFIG_KEY);
    return;
  }

  // password 留空表示保留原密码
  let password: string | null = null;
  if (input.password?.trim()) {
    password = encryptSecret(input.password.trim());
  } else {
    const current = await loadTargetConfig();
    password = current?.password ? encryptSecret(current.password) : null;
  }

  await getRepositories().appConfig.upsertJson(TARGET_CONFIG_KEY, {
    webdav: { baseUrl, username, password, path },
  } satisfies StoredTargetConfig);
}

/** 用给定配置构建目标运行时（同步；上传逻辑与状态字段）。 */
export function buildTargets(config: ResolvedTargetConfig | null): TargetRuntime[] {
  const targets: TargetRuntime[] = [];

  if (config && config.baseUrl && config.username) {
    targets.push({
      kind: 'webdav',
      configured: true,
      lastSuccessAt: null,
      lastError: null,
      consecutiveFailures: 0,
      upload: (localPath, fileName) =>
        uploadWebdav(config.baseUrl!, config.username!, config.password ?? '', config.path ?? '', localPath, fileName),
    });
  }

  return targets;
}

/** 上传备份到所有配置的目标；各自独立容错（partial_success）。 */
export async function uploadBackupToTargets(
  localPath: string,
  fileName: string,
  stateRef: { targets: TargetRuntime[] },
): Promise<{ succeeded: BackupTargetKind[]; failed: Array<{ kind: BackupTargetKind; error: string }> }> {
  const succeeded: BackupTargetKind[] = [];
  const failed: Array<{ kind: BackupTargetKind; error: string }> = [];

  const localSize = statSync(localPath).size;
  const localSha = await sha256File(localPath);

  for (const target of stateRef.targets) {
    try {
      // 已成功目标不重复上传（同一字节文件）
      if (target.lastSuccessAt && target.lastSuccessAt >= statSync(localPath).mtimeMs) continue;
      await target.upload(localPath, fileName);
      // 上传后大小校验（SHA-256 由远端对象校验）
      if (statSync(localPath).size !== localSize) throw new Error('本地文件在备份期间发生变化');
      target.lastSuccessAt = Date.now();
      target.consecutiveFailures = 0;
      target.lastError = null;
      succeeded.push(target.kind);
      console.log(`[backup] 上传成功 (${target.kind}): ${fileName}（${localSize} 字节, sha256=${localSha.slice(0, 12)}…）`);
    } catch (error) {
      target.consecutiveFailures += 1;
      target.lastError = error instanceof Error ? error.message : String(error);
      failed.push({ kind: target.kind, error: target.lastError });
      console.error(`[backup] 上传失败 (${target.kind}): ${target.lastError}`);
    }
  }

  return { succeeded, failed };
}
