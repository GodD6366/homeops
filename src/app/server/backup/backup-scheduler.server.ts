import { createLocalBackup, getRetainCount, pruneLocalBackups } from '@/app/server/backup/backup.server';
import { buildTargets, loadTargetConfig, uploadBackupToTargets } from '@/app/server/backup/targets/backup-targets.server';

/**
 * 备份调度器（PLAN 阶段五）：默认每日 03:00 执行加密备份。
 * 失败目标按 1、5、30 分钟重试（本地备份失败重试 3 次）；已成功目标不重复上传。
 * 通过 BACKUP_SCHEDULE_CRON_HOURS（0-23）调整小时，BACKUP_ENABLED=false 关闭。
 * 上传目标在每次执行时从 DB/环境变量重载，UI 保存配置后立即生效。
 */

const CHECK_INTERVAL_MS = 60_000;
const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000];
const MAX_FAILURES = RETRY_DELAYS_MS.length;

interface SchedulerState {
  timer: ReturnType<typeof setInterval> | null;
  lastBackupAt: number;
  lastAttemptAt: number;
  consecutiveFailures: number;
  nextRetryAt: number;
  inFlight: Promise<void> | null;
  targets: ReturnType<typeof buildTargets>;
}

const globalForBackup = globalThis as typeof globalThis & { __backupSchedulerState?: SchedulerState };

function getState(): SchedulerState {
  globalForBackup.__backupSchedulerState ??= {
    timer: null,
    lastBackupAt: 0,
    lastAttemptAt: 0,
    consecutiveFailures: 0,
    nextRetryAt: 0,
    inFlight: null,
    targets: [],
  };
  return globalForBackup.__backupSchedulerState;
}

/** 重载目标配置并迁移既有状态（按 kind 保留成功/失败记录，避免已成功目标重复上传）。 */
async function reloadTargets(state: SchedulerState): Promise<void> {
  const targets = buildTargets(await loadTargetConfig());
  for (const target of targets) {
    const prev = state.targets.find((item) => item.kind === target.kind);
    if (prev) {
      target.lastSuccessAt = prev.lastSuccessAt;
      target.lastError = prev.lastError;
      target.consecutiveFailures = prev.consecutiveFailures;
    }
  }
  state.targets = targets;
}

function isEnabled(): boolean {
  return !['0', 'false', 'no', 'off'].includes((process.env.BACKUP_ENABLED ?? 'true').toLowerCase());
}

function backupHour(): number {
  const parsed = Number(process.env.BACKUP_SCHEDULE_HOURS ?? 3);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : 3;
}

function shouldRun(now: number): boolean {
  const state = getState();
  if (now < state.nextRetryAt) return false;
  if (state.consecutiveFailures > 0) {
    // 重试窗口内（1/5/30 分钟）立即执行
    return state.lastBackupAt === 0 || now - state.lastAttemptAt >= 60_000;
  }
  const date = new Date(now);
  const target = new Date(now);
  target.setHours(backupHour(), 0, 0, 0);
  // 今天的目标时刻已过且尚未在今天备份
  return now >= target.getTime() && date.getDate() === target.getDate() && state.lastBackupAt < target.getTime();
}

async function runBackup(): Promise<void> {
  const state = getState();
  if (state.inFlight) return state.inFlight;
  state.inFlight = (async () => {
    const now = Date.now();
    state.lastAttemptAt = now;
    try {
      const backup = await createLocalBackup();
      pruneLocalBackups(await getRetainCount());
      // 每次执行前重载目标配置，UI 保存后立即生效
      await reloadTargets(state);
      // 上传到所有配置目标（各自独立容错，允许 partial_success）
      if (state.targets.length > 0) {
        await uploadBackupToTargets(backup.path, `${backup.id}.msbackup`, state);
      }
      state.lastBackupAt = Date.now();
      state.consecutiveFailures = 0;
      state.nextRetryAt = 0;
      console.log(`[backup] 定时加密备份完成: ${backup.id}（${(backup.sizeBytes / 1024).toFixed(0)} KB）`);
    } catch (error) {
      state.consecutiveFailures += 1;
      const delay = state.consecutiveFailures <= MAX_FAILURES
        ? RETRY_DELAYS_MS[state.consecutiveFailures - 1]
        : 30 * 60_000;
      state.nextRetryAt = Date.now() + delay;
      console.error(`[backup] 定时备份失败（第 ${state.consecutiveFailures} 次，${delay / 60_000} 分钟后重试）:`, error instanceof Error ? error.message : error);
    } finally {
      state.inFlight = null;
    }
  })();
  return state.inFlight;
}

export function ensureBackupScheduler(): void {
  if (!isEnabled()) return;
  const state = getState();
  if (state.timer) return;
  state.timer = setInterval(() => {
    if (shouldRun(Date.now())) {
      void runBackup();
    }
  }, CHECK_INTERVAL_MS);
  state.timer.unref();
}
