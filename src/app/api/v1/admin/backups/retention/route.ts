import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { getRetainCount, saveRetainCount } from '@/app/server/backup/backup.server';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/backups/retention —— 当前保留版本数。 */
export async function GET(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;
  return apiSuccess({ retainCount: await getRetainCount() });
}

/** PUT /api/v1/admin/backups/retention —— 设置保留版本数（1-100）。 */
export async function PUT(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError(400, '请求体必须是合法 JSON');
  }

  const count = Number(body.retainCount);
  if (!Number.isInteger(count) || count < 1 || count > 100) {
    return apiError(400, '保留版本数必须是 1-100 的整数');
  }

  await saveRetainCount(count);
  return apiSuccess({ message: `已设置保留版本数：${count}`, retainCount: count });
}
