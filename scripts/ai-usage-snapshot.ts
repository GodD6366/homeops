/**
 * 手动执行 AI 用量历史快照（本地排查 / 运维补数用）。
 *
 * 用法：
 *   npm run ai-usage:snapshot           # 增量（首次运行自动全量回填）
 *   npm run ai-usage:snapshot -- --full # 强制全量回填（补齐历史缺口）
 *
 * 生产环境的自动采集由 instrumentation.ts 注册（AI_USAGE_DAILY_SNAPSHOT_ENABLED 控制）。
 */

import { config as loadEnv } from 'dotenv';
import { getRepositories } from '@/app/server/repositories';
import { runAiUsageSnapshotOnce } from '@/app/server/ai-usage-snapshot.server';

loadEnv({ path: '.env', quiet: true });
loadEnv({ path: '.env.local', override: true, quiet: true });

async function main() {
  const full = process.argv.includes('--full');
  const result = await runAiUsageSnapshotOnce({ full });
  console.log(
    `[ai-usage] 快照完成（${result.full ? '全量回填' : '增量'}）：${result.keys} 个 Key / `
    + `按 Key 天 ${result.keyDays} 行 / 小时 ${result.keyHours} 行 / `
    + `全平台 ${result.platformDays} 天 / 模型 ${result.modelDays} 行 / 账号 ${result.accountDays} 行`,
  );
  for (const failure of result.failures) console.warn(`[ai-usage] ${failure}`);

  const repository = getRepositories().aiUsage;
  const [daily, hourly, platform, models, accounts] = await Promise.all([
    repository.listDailyStatsSince(result.sourceId, '1970-01-01'),
    repository.listHourlyStatsSince(result.sourceId, '1970-01-01 00:00'),
    repository.listPlatformDailyStatsSince(result.sourceId, '1970-01-01'),
    repository.listModelDailyStatsSince(result.sourceId, '1970-01-01'),
    repository.listAccountDailyStatsSince(result.sourceId, '1970-01-01'),
  ]);
  const coverage = (days: string[]) => (days.length > 0
    ? `${days.length} 天（${days[0]} -> ${days[days.length - 1]}）`
    : '无数据');
  console.log(`[ai-usage] 库内覆盖：按 Key 天 ${coverage([...new Set(daily.map((row) => row.day))].sort())}`);
  console.log(`[ai-usage] 库内覆盖：按 Key 小时 ${coverage([...new Set(hourly.map((row) => row.bucket.slice(0, 10)))].sort())} / ${hourly.length} 行`);
  console.log(`[ai-usage] 库内覆盖：全平台天 ${coverage([...new Set(platform.map((row) => row.day))].sort())}`);
  console.log(`[ai-usage] 库内覆盖：模型天 ${coverage([...new Set(models.map((row) => row.day))].sort())} / ${models.length} 行`);
  console.log(`[ai-usage] 库内覆盖：账号天 ${coverage([...new Set(accounts.map((row) => row.day))].sort())} / ${accounts.length} 行`);
}

main().catch((error) => {
  console.error('[ai-usage] 快照失败:', error);
  process.exit(1);
});
