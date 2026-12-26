import { NextRequest } from 'next/server';

import { getAiUsageConfig, computeAiUsageSourceId } from '@/app/server/ai-usage-config.server';
import { getRepositories } from '@/app/server/repositories';
import { migrateHistoryData } from '@/app/server/ai-usage-history-migration.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';
import { handleCORS } from '@/app/api/cors-handler';

interface HistoryStats {
  type: string;
  earliest: string | null;
  latest: string | null;
  daysCount: number;
  keysCount?: number;
  recordsCount: number;
}

/**
 * 历史数据迁移 API
 * GET - 检查当前历史数据覆盖情况
 * POST - 从旧数据源同步历史数据
 */
export const GET = async (): Promise<Response> => {
  try {
    const config = await getAiUsageConfig();
    const sourceId = computeAiUsageSourceId(config.baseUrl);
    const repo = getRepositories().aiUsage;

    // 检查各类历史数据
    const [dailyStats, hourlyStats, accountStats, platformStats, modelStats] = await Promise.all([
      repo.listDailyStatsSince(sourceId, '2020-01-01'),
      repo.listHourlyStatsSince(sourceId, '2020-01-01'),
      repo.listAccountDailyStatsSince(sourceId, '2020-01-01'),
      repo.listPlatformDailyStatsSince(sourceId, '2020-01-01'),
      repo.listModelDailyStatsSince(sourceId, '2020-01-01'),
    ]);

    const stats: HistoryStats[] = [
      {
        type: '按 Key 天级',
        earliest: dailyStats.length > 0 ? dailyStats[0].day : null,
        latest: dailyStats.length > 0 ? dailyStats[dailyStats.length - 1].day : null,
        daysCount: new Set(dailyStats.map(r => r.day)).size,
        keysCount: new Set(dailyStats.map(r => r.keyId)).size,
        recordsCount: dailyStats.length,
      },
      {
        type: '按 Key 小时级',
        earliest: hourlyStats.length > 0 ? hourlyStats[0].bucket : null,
        latest: hourlyStats.length > 0 ? hourlyStats[hourlyStats.length - 1].bucket : null,
        daysCount: 0,
        recordsCount: hourlyStats.length,
      },
      {
        type: '账号天级',
        earliest: accountStats.length > 0 ? accountStats[0].day : null,
        latest: accountStats.length > 0 ? accountStats[accountStats.length - 1].day : null,
        daysCount: new Set(accountStats.map(r => r.day)).size,
        recordsCount: accountStats.length,
      },
      {
        type: '全平台天级',
        earliest: platformStats.length > 0 ? platformStats[0].day : null,
        latest: platformStats.length > 0 ? platformStats[platformStats.length - 1].day : null,
        daysCount: new Set(platformStats.map(r => r.day)).size,
        recordsCount: platformStats.length,
      },
      {
        type: '模型天级',
        earliest: modelStats.length > 0 ? modelStats[0].day : null,
        latest: modelStats.length > 0 ? modelStats[modelStats.length - 1].day : null,
        daysCount: new Set(modelStats.map(r => r.day)).size,
        recordsCount: modelStats.length,
      },
    ];

    return SUCCESS({ stats, currentSource: config.baseUrl }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('检查历史数据失败:', error);
    return ERROR({ message: '检查历史数据失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export const POST = async (request: NextRequest): Promise<Response> => {
  try {
    const body = await request.json() as { oldSourceUrl: string; oldApiKey: string; dryRun?: boolean };

    if (!body.oldSourceUrl || !body.oldApiKey) {
      return ERROR({ message: '请提供旧数据源 URL 和 API Key' }, { status: 400, headers: CORS_HEADERS });
    }

    // 调用迁移服务
    const result = await migrateHistoryData(
      { baseUrl: body.oldSourceUrl, apiKey: body.oldApiKey },
      { dryRun: body.dryRun ?? false }
    );

    if (result.success) {
      return SUCCESS({
        message: body.dryRun
          ? `预检查完成：发现 ${result.stats.dailyStats.fetched} 条天级数据，${result.stats.hourlyStats.fetched} 条小时级数据`
          : `同步成功：写入 ${result.stats.dailyStats.written} 条天级数据，${result.stats.hourlyStats.written} 条小时级数据`,
        stats: result.stats,
        errors: result.errors
      }, { headers: CORS_HEADERS });
    } else {
      return ERROR({
        message: `同步失败：${result.errors.join('; ')}`,
        stats: result.stats
      }, { status: 500, headers: CORS_HEADERS });
    }
  } catch (error) {
    console.error('同步历史数据失败:', error);
    return ERROR({ message: '同步历史数据失败' }, { status: 500, headers: CORS_HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
