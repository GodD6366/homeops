import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { createRestoreJob } from '@/app/server/backup/backup.server';
import { restoreJobSchema } from '@/app/server/schemas/v1';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/admin/backups/restore-jobs
 * 生成单次使用、15 分钟过期的恢复任务（不二次验证密码），
 * 返回不含凭据的恢复命令：npm run db:restore -- --job <one-time-token>
 */
export async function POST(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;

  const parsed = restoreJobSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return apiError(400, '参数格式错误', parsed.error.flatten().fieldErrors);

  try {
    const job = createRestoreJob(parsed.data.backupId);
    return apiSuccess({
      command: job.command,
      expiresInSec: 15 * 60,
      note: '恢复任务单次使用、15 分钟过期；请在服务器上执行该命令完成恢复',
    });
  } catch (error) {
    return apiError(400, error instanceof Error ? error.message : '创建恢复任务失败');
  }
}
