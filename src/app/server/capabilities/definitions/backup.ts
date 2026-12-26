import { z } from 'zod';

import {
  createLocalBackup,
  deleteLocalBackup,
  createRestoreJob,
  getRetainCount,
  listLocalBackups,
  pruneLocalBackups,
  saveRetainCount,
} from '@/app/server/backup/backup.server';
import {
  buildTargets,
  loadTargetConfig,
  saveTargetConfig,
  uploadBackupToTargets,
} from '@/app/server/backup/targets/backup-targets.server';
import { CapabilityError } from '@/app/server/capabilities/registry';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';

const backupDeleteSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(100),
  confirm: confirmField('删除加密备份文件必须显式确认，值为 CONFIRM'),
});

const restoreJobSchema = z.object({
  backupId: z.string().trim().min(1),
  confirm: confirmField('生成一次性恢复命令必须显式确认，值为 CONFIRM'),
});

const triggerSchema = z.object({
  confirm: confirmField('立即创建并上传加密备份可能耗时，必须显式确认，值为 CONFIRM'),
});

export const backupCapabilities: CapabilityDefinition[] = [
  {
    domain: 'backup',
    verb: 'list',
    title: '列出本地备份',
    description: '返回本地加密备份清单（id/大小/创建时间；不暴露本地路径）。',
    inputSchema: z.object({}),
    scope: 'backup:read',
    feature: 'backup',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => ({
      backups: listLocalBackups().map((backup) => ({
        id: backup.id,
        sizeBytes: backup.sizeBytes,
        createdAt: backup.createdAt,
      })),
      encryptionRequired: Boolean(process.env.BACKUP_ENCRYPTION_KEY),
    }),
  },
  {
    domain: 'backup',
    verb: 'targets_list',
    title: '读取备份上传目标配置',
    description: '返回 WebDAV 上传目标配置；密码只返回“是否已配置”，不返回明文。',
    inputSchema: z.object({}),
    scope: 'backup:read',
    feature: 'backup',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => {
      const config = await loadTargetConfig();
      return {
        target: config
          ? {
            baseUrl: config.baseUrl,
            username: config.username,
            path: config.path,
            passwordConfigured: Boolean(config.password),
            source: config.source,
          }
          : null,
      };
    },
  },
  {
    domain: 'backup',
    verb: 'retention_get',
    title: '读取备份保留数量',
    description: '返回本地备份保留份数。',
    inputSchema: z.object({}),
    scope: 'backup:read',
    feature: 'backup',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => ({ retainCount: await getRetainCount() }),
  },
  {
    domain: 'backup',
    verb: 'retention_set',
    title: '设置备份保留数量',
    description: '设置本地备份保留份数（1–1000）。',
    inputSchema: z.object({ count: z.number().int().min(1).max(1_000) }),
    scope: 'backup:write',
    feature: 'backup',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { count } = params as { count: number };
      await saveRetainCount(count);
      return { retainCount: await getRetainCount() };
    },
  },
  {
    domain: 'backup',
    verb: 'targets_update',
    title: '更新备份上传目标',
    description: '更新 WebDAV 上传目标（password 留空保留原密码；全空清除配置回退环境变量）。',
    inputSchema: z.object({
      baseUrl: z.string().trim().max(2_000).nullable().default(null),
      username: z.string().trim().max(200).nullable().default(null),
      password: z.string().max(500).nullable().default(null),
      path: z.string().trim().max(500).nullable().default(null),
    }),
    scope: 'backup:write',
    feature: 'backup',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const input = params as { baseUrl: string | null; username: string | null; password: string | null; path: string | null };
      await saveTargetConfig(input);
      const config = await loadTargetConfig();
      return {
        message: '配置已更新',
        target: config ? { baseUrl: config.baseUrl, username: config.username, path: config.path, passwordConfigured: Boolean(config.password) } : null,
      };
    },
  },
  {
    domain: 'backup',
    verb: 'trigger',
    title: '手动触发加密备份',
    description: '立即创建本地加密备份，清理超量旧备份，并上传到全部已配置目标。',
    inputSchema: triggerSchema,
    scope: 'backup:write',
    feature: 'backup',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    confirmLabel: '备份耗时且会上传到远程目标，必须显式确认',
    handler: async () => {
      const backup = await createLocalBackup();
      pruneLocalBackups(await getRetainCount());
      const targets = buildTargets(await loadTargetConfig());
      const upload = targets.length > 0
        ? await uploadBackupToTargets(backup.path, `${backup.id}.msbackup`, { targets })
        : { succeeded: [], failed: [] };
      return {
        backup: { id: backup.id, sizeBytes: backup.sizeBytes, createdAt: backup.createdAt },
        message: upload.succeeded.length > 0 ? `加密备份已创建并上传（${upload.succeeded.join('、')}）` : '加密备份已创建',
        upload,
      };
    },
  },
  {
    domain: 'backup',
    verb: 'delete',
    title: '删除本地备份',
    description: '批量删除本地加密备份文件。',
    inputSchema: backupDeleteSchema,
    scope: 'backup:write',
    feature: 'backup',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    confirmLabel: '删除备份文件不可恢复，必须显式确认',
    handler: async ({ params }) => {
      const { ids } = params as z.infer<typeof backupDeleteSchema>;
      const results = ids.map((id) => deleteLocalBackup(id));
      const deleted = results.filter((result) => result.ok).length;
      const failed = results.filter((result) => !result.ok);
      if (deleted === 0) throw new CapabilityError(404, failed[0]?.message ?? '备份不存在');
      return {
        message: failed.length > 0 ? `已删除 ${deleted} 份备份（${failed.length} 份不存在）` : `已删除 ${deleted} 份备份`,
        deleted,
        failed: failed.map((item) => item.message),
      };
    },
  },
  {
    domain: 'backup',
    verb: 'restore_job',
    title: '生成恢复命令',
    description: '为指定备份生成单次使用、15 分钟过期的本机恢复命令（不含凭据；恢复仍在本机执行）。',
    inputSchema: restoreJobSchema,
    scope: 'backup:write',
    feature: 'backup',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    confirmLabel: '恢复任务会停止服务并替换数据库，生成命令必须显式确认',
    handler: async ({ params }) => {
      const { backupId } = params as z.infer<typeof restoreJobSchema>;
      const job = createRestoreJob(backupId);
      return {
        jobToken: job.jobToken,
        command: job.command,
        expiresInSeconds: 15 * 60,
        note: '请在本机 homeops 目录执行该命令；token 单次使用、15 分钟过期',
      };
    },
  },
];
