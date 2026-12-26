import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { loadTargetConfig, saveTargetConfig } from '@/app/server/backup/targets/backup-targets.server';

export const dynamic = 'force-dynamic';

/** 校验 WebDAV 基础 URL 协议；返回 trim 后的值或 null（空串视为未配置）。 */
function normalizeBaseUrl(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return null;
  let protocol: string;
  try {
    protocol = new URL(raw).protocol.replace(/:$/, '').toLowerCase();
  } catch {
    throw new Error(`URL 无法解析: ${raw}`);
  }
  if (protocol !== 'http' && protocol !== 'https') {
    throw new Error(`WebDAV URL 协议必须是 http 或 https: ${raw}`);
  }
  if (new URL(raw).username || new URL(raw).password) {
    throw new Error('URL 中不能包含账号密码，请使用下方单独的账号/密码字段');
  }
  // 只保留协议 + host（路径走单独字段）
  const parsed = new URL(raw);
  return `${parsed.protocol}//${parsed.host}`;
}

function normalizeOptional(value: unknown): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  return raw || null;
}

/** GET /api/v1/admin/backups/targets —— 当前生效的 WebDAV 目标配置（密码不回传，仅返回是否已设置）。 */
export async function GET(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;

  const config = await loadTargetConfig();
  return apiSuccess({
    config: {
      webdav: {
        baseUrl: config?.baseUrl ?? null,
        username: config?.username ?? null,
        path: config?.path ?? null,
        hasPassword: Boolean(config?.password),
        source: config?.source ?? null,
      },
    },
  });
}

/** PUT /api/v1/admin/backups/targets —— 保存 WebDAV 目标配置（password 留空表示保留原密码）。 */
export async function PUT(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError(400, '请求体必须是合法 JSON');
  }

  const webdav = (body.webdav && typeof body.webdav === 'object' ? body.webdav : {}) as Record<string, unknown>;

  let baseUrl: string | null;
  try {
    baseUrl = normalizeBaseUrl(webdav.baseUrl);
  } catch (error) {
    return apiError(400, error instanceof Error ? error.message : 'WebDAV 配置校验失败');
  }

  await saveTargetConfig({
    baseUrl,
    username: normalizeOptional(webdav.username),
    password: typeof webdav.password === 'string' && webdav.password.trim() ? webdav.password.trim() : null,
    path: normalizeOptional(webdav.path),
  });

  return apiSuccess({ message: 'WebDAV 目标已保存' });
}
