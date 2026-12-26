import { requireScope } from '@/app/server/auth/guard.server';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { createLocalBackup, deleteLocalBackup, getRetainCount, listLocalBackups, pruneLocalBackups } from '@/app/server/backup/backup.server';
import { buildTargets, loadTargetConfig, uploadBackupToTargets } from '@/app/server/backup/targets/backup-targets.server';

export const dynamic = 'force-dynamic';

/** GET /api/v1/admin/backups —— 本地加密备份列表。 */
export async function GET(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;
  const backups = listLocalBackups().map((backup) => ({
    id: backup.id,
    sizeBytes: backup.sizeBytes,
    createdAt: backup.createdAt,
  }));
  return apiSuccess({ backups, encryptionRequired: Boolean(process.env.BACKUP_ENCRYPTION_KEY) });
}

/** POST /api/v1/admin/backups —— 手动触发加密备份，并上传到所有已配置目标。 */
export async function POST(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;
  try {
    const backup = await createLocalBackup();
    pruneLocalBackups(await getRetainCount());
    const targets = buildTargets(await loadTargetConfig());
    const upload = targets.length > 0
      ? await uploadBackupToTargets(backup.path, `${backup.id}.msbackup`, { targets })
      : { succeeded: [], failed: [] };
    return apiSuccess({
      backup: { id: backup.id, sizeBytes: backup.sizeBytes, createdAt: backup.createdAt },
      message: upload.succeeded.length > 0 ? `加密备份已创建并上传（${upload.succeeded.join('、')}）` : '加密备份已创建',
      upload,
    });
  } catch (error) {
    return apiError(500, error instanceof Error ? error.message : '备份失败');
  }
}

/** DELETE /api/v1/admin/backups?backupId=a,b,c —— 删除本地备份记录（支持逗号分隔批量）。 */
export async function DELETE(request: Request) {
  const guard = await requireScope(request.headers, 'admin:backups');
  if (!guard.ok) return guard.response;
  const ids = (new URL(request.url).searchParams.get('backupId') ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids.length === 0) return apiError(400, '缺少 backupId');

  const results = ids.map((id) => deleteLocalBackup(id));
  const deleted = results.filter((result) => result.ok).length;
  const failed = results.filter((result) => !result.ok);
  if (deleted === 0) {
    return apiError(404, failed[0]?.message ?? '备份不存在');
  }
  return apiSuccess({
    message: failed.length > 0 ? `已删除 ${deleted} 份备份（${failed.length} 份不存在）` : `已删除 ${deleted} 份备份`,
    deleted,
    failed: failed.map((item) => item.message),
  });
}
