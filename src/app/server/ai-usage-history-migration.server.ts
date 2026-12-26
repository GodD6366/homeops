import { getAiUsageConfig, computeAiUsageSourceId } from '@/app/server/ai-usage-config.server';
import { getRepositories } from '@/app/server/repositories';
import { discoverKeys, fetchAccountMeta, requestJson } from '@/app/server/ai-usage.server';
import type {
  AiUsageDailyStatRow,
  AiUsageHourlyStatRow,
  AiUsageAccountDailyStatRow,
  AiUsagePlatformDailyStatRow,
  AiUsageModelDailyStatRow
} from '@/app/server/repositories/ai-usage.repository';

interface MigrationSource {
  baseUrl: string;
  apiKey: string;
}

interface MigrationResult {
  success: boolean;
  stats: {
    dailyStats: { fetched: number; merged: number; written: number };
    hourlyStats: { fetched: number; merged: number; written: number };
    accountStats: { fetched: number; merged: number; written: number };
    platformStats: { fetched: number; merged: number; written: number };
    modelStats: { fetched: number; merged: number; written: number };
  };
  errors: string[];
}

/**
 * 从旧数据源迁移历史数据到本地数据库
 */
export async function migrateHistoryData(
  oldSource: MigrationSource,
  options: { dryRun?: boolean; startDate?: string; endDate?: string } = {}
): Promise<MigrationResult> {
  const { dryRun = false, startDate = '2020-01-01', endDate = formatDate(new Date()) } = options;
  const errors: string[] = [];
  const result: MigrationResult = {
    success: false,
    stats: {
      dailyStats: { fetched: 0, merged: 0, written: 0 },
      hourlyStats: { fetched: 0, merged: 0, written: 0 },
      accountStats: { fetched: 0, merged: 0, written: 0 },
      platformStats: { fetched: 0, merged: 0, written: 0 },
      modelStats: { fetched: 0, merged: 0, written: 0 },
    },
    errors,
  };

  try {
    // 获取当前配置和旧数据源的 sourceId
    const currentConfig = await getAiUsageConfig();
    const oldSourceId = computeAiUsageSourceId(oldSource.baseUrl);
    const newSourceId = computeAiUsageSourceId(currentConfig.baseUrl);

    console.log(`[history-migration] 开始迁移: ${oldSource.baseUrl} -> ${currentConfig.baseUrl}`);
    console.log(`[history-migration] Old sourceId: ${oldSourceId}, New sourceId: ${newSourceId}`);
    console.log(`[history-migration] 日期范围: ${startDate} 到 ${endDate}`);
    console.log(`[history-migration] 模式: ${dryRun ? '预检查' : '正式同步'}`);

    const repo = getRepositories().aiUsage;

    // 1. 迁移按 Key 天级数据
    try {
      const oldDaily = await fetchDailyStatsFromSource(oldSource, startDate, endDate);
      result.stats.dailyStats.fetched = oldDaily.length;

      if (oldDaily.length > 0) {
        const localDaily = await repo.listDailyStatsSince(newSourceId, startDate);
        const merged = mergeDailyStats(oldDaily, localDaily);
        result.stats.dailyStats.merged = merged.length;

        if (!dryRun) {
          await repo.upsertDailyStats(newSourceId, merged);
          result.stats.dailyStats.written = merged.length;
        }
      }
    } catch (error) {
      errors.push(`按 Key 天级数据迁移失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }

    // 2. 迁移按 Key 小时级数据
    try {
      const oldHourly = await fetchHourlyStatsFromSource(oldSource, startDate, endDate);
      result.stats.hourlyStats.fetched = oldHourly.length;

      if (oldHourly.length > 0) {
        const localHourly = await repo.listHourlyStatsSince(newSourceId, startDate);
        const merged = mergeHourlyStats(oldHourly, localHourly);
        result.stats.hourlyStats.merged = merged.length;

        if (!dryRun) {
          await repo.upsertHourlyStats(newSourceId, merged);
          result.stats.hourlyStats.written = merged.length;
        }
      }
    } catch (error) {
      errors.push(`按 Key 小时级数据迁移失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }

    // 3. 迁移账号天级数据
    try {
      const oldAccount = await fetchAccountStatsFromSource(oldSource, startDate, endDate);
      result.stats.accountStats.fetched = oldAccount.length;

      if (oldAccount.length > 0) {
        const localAccount = await repo.listAccountDailyStatsSince(newSourceId, startDate);
        const merged = mergeAccountStats(oldAccount, localAccount);
        result.stats.accountStats.merged = merged.length;

        if (!dryRun) {
          await repo.upsertAccountDailyStats(newSourceId, merged);
          result.stats.accountStats.written = merged.length;
        }
      }
    } catch (error) {
      errors.push(`账号天级数据迁移失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }

    // 4. 迁移全平台天级数据
    try {
      const oldPlatform = await fetchPlatformStatsFromSource(oldSource, startDate, endDate);
      result.stats.platformStats.fetched = oldPlatform.length;

      if (oldPlatform.length > 0) {
        const localPlatform = await repo.listPlatformDailyStatsSince(newSourceId, startDate);
        const merged = mergePlatformStats(oldPlatform, localPlatform);
        result.stats.platformStats.merged = merged.length;

        if (!dryRun) {
          await repo.upsertPlatformDailyStats(newSourceId, merged);
          result.stats.platformStats.written = merged.length;
        }
      }
    } catch (error) {
      errors.push(`全平台天级数据迁移失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }

    // 5. 迁移模型天级数据
    try {
      const oldModel = await fetchModelStatsFromSource(oldSource, startDate, endDate);
      result.stats.modelStats.fetched = oldModel.length;

      if (oldModel.length > 0) {
        const localModel = await repo.listModelDailyStatsSince(newSourceId, startDate);
        const merged = mergeModelStats(oldModel, localModel);
        result.stats.modelStats.merged = merged.length;

        if (!dryRun) {
          await repo.upsertModelDailyStats(newSourceId, merged);
          result.stats.modelStats.written = merged.length;
        }
      }
    } catch (error) {
      errors.push(`模型天级数据迁移失败: ${error instanceof Error ? error.message : '未知错误'}`);
    }

    result.success = errors.length === 0;
    console.log(`[history-migration] 完成: ${result.success ? '成功' : '部分失败'}`);
    console.log(`[history-migration] 统计:`, JSON.stringify(result.stats, null, 2));

    return result;
  } catch (error) {
    errors.push(`迁移过程失败: ${error instanceof Error ? error.message : '未知错误'}`);
    return result;
  }
}

// ============================================================================
// 数据拉取函数（从旧数据源）
// ============================================================================

async function fetchDailyStatsFromSource(
  source: MigrationSource,
  startDate: string,
  endDate: string
): Promise<Omit<AiUsageDailyStatRow, 'sourceId'>[]> {
  console.log(`[migration] 拉取天级数据: ${startDate} -> ${endDate}`);

  // 1. 获取所有 Key 列表
  const config = await getAiUsageConfig();
  const accountMeta = await fetchAccountMeta(source.baseUrl, source.apiKey);
  const discovery = await discoverKeys(
    source.baseUrl,
    source.apiKey,
    config.accounts,
    accountMeta.accounts,
    accountMeta.groupNames,
    null
  );

  const keyIds = discovery.keys.map(k => k.id);
  const results: Omit<AiUsageDailyStatRow, 'sourceId'>[] = [];

  // 2. 并发拉取每个 Key 的数据
  const CONCURRENCY = 5;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, keyIds.length) }, async () => {
    while (cursor < keyIds.length) {
      const keyId = keyIds[cursor];
      cursor += 1;

      try {
        const path = `/admin/dashboard/trend?${new URLSearchParams({
          start_date: startDate,
          end_date: endDate,
          granularity: 'day',
          api_key_id: String(keyId),
          timezone: 'Asia/Shanghai',
        }).toString()}`;

        const raw = await requestJson(source.baseUrl, source.apiKey, path);
        const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        const points = Array.isArray(data.data) ? data.data : [];

        for (const point of points) {
          const entry = point && typeof point === 'object' ? point as Record<string, unknown> : {};
          const day = String(entry.date || '');
          if (!day || day >= formatDate(new Date())) continue; // 跳过今天

          results.push({
            keyId,
            day,
            requests: toNumber(entry.requests),
            tokens: toBigInt(entry.tokens),
            cost: toNumber(entry.cost),
            updatedAt: BigInt(Date.now()),
          });
        }
      } catch (error) {
        console.error(`[migration] Key ${keyId} 天级数据拉取失败:`, error);
      }
    }
  });

  await Promise.all(workers);
  return results;
}

async function fetchHourlyStatsFromSource(
  source: MigrationSource,
  startDate: string,
  endDate: string
): Promise<Omit<AiUsageHourlyStatRow, 'sourceId'>[]> {
  console.log(`[migration] 拉取小时级数据: ${startDate} -> ${endDate}`);

  const config = await getAiUsageConfig();
  const accountMeta = await fetchAccountMeta(source.baseUrl, source.apiKey);
  const discovery = await discoverKeys(
    source.baseUrl,
    source.apiKey,
    config.accounts,
    accountMeta.accounts,
    accountMeta.groupNames,
    null
  );

  const keyIds = discovery.keys.map(k => k.id);
  const results: Omit<AiUsageHourlyStatRow, 'sourceId'>[] = [];
  const currentHour = formatHour(new Date());

  const CONCURRENCY = 5;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, keyIds.length) }, async () => {
    while (cursor < keyIds.length) {
      const keyId = keyIds[cursor];
      cursor += 1;

      try {
        const path = `/admin/dashboard/trend?${new URLSearchParams({
          start_date: startDate,
          end_date: endDate,
          granularity: 'hour',
          api_key_id: String(keyId),
          timezone: 'Asia/Shanghai',
        }).toString()}`;

        const raw = await requestJson(source.baseUrl, source.apiKey, path);
        const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        const points = Array.isArray(data.data) ? data.data : [];

        for (const point of points) {
          const entry = point && typeof point === 'object' ? point as Record<string, unknown> : {};
          const bucket = String(entry.date || '');
          if (!bucket || bucket >= currentHour) continue; // 跳过当前小时

          results.push({
            keyId,
            bucket,
            requests: toNumber(entry.requests),
            tokens: toBigInt(entry.tokens),
            cost: toNumber(entry.cost),
            updatedAt: BigInt(Date.now()),
          });
        }
      } catch (error) {
        console.error(`[migration] Key ${keyId} 小时级数据拉取失败:`, error);
      }
    }
  });

  await Promise.all(workers);
  return results;
}

async function fetchAccountStatsFromSource(
  source: MigrationSource,
  startDate: string,
  endDate: string
): Promise<Omit<AiUsageAccountDailyStatRow, 'sourceId'>[]> {
  console.log(`[migration] 拉取账号数据: ${startDate} -> ${endDate}`);

  const config = await getAiUsageConfig();
  const accountIds = config.accounts.map(a => a.id);
  const results: Omit<AiUsageAccountDailyStatRow, 'sourceId'>[] = [];
  const today = formatDate(new Date());

  // 计算需要多少天
  const start = new Date(startDate);
  const end = new Date(endDate);
  const days = Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;

  for (const accountId of accountIds) {
    try {
      const path = `/admin/accounts/${accountId}/stats?days=${Math.min(days, 90)}`;
      const raw = await requestJson(source.baseUrl, source.apiKey, path);
      const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      const history = Array.isArray(data.history) ? data.history : [];

      for (const point of history) {
        const entry = point && typeof point === 'object' ? point as Record<string, unknown> : {};
        const day = String(entry.date || '');
        if (!day || day < startDate || day > endDate || day >= today) continue;

        results.push({
          accountId,
          day,
          requests: toNumber(entry.requests),
          tokens: toBigInt(entry.tokens),
          cost: toNumber(entry.cost),
          actualCost: toNumber(entry.actual_cost),
          userCost: toNumber(entry.user_cost),
          updatedAt: BigInt(Date.now()),
        });
      }
    } catch (error) {
      console.error(`[migration] 账号 ${accountId} 数据拉取失败:`, error);
    }
  }

  return results;
}

async function fetchPlatformStatsFromSource(
  source: MigrationSource,
  startDate: string,
  endDate: string
): Promise<Omit<AiUsagePlatformDailyStatRow, 'sourceId'>[]> {
  console.log(`[migration] 拉取平台数据: ${startDate} -> ${endDate}`);

  try {
    const path = `/admin/dashboard/trend?${new URLSearchParams({
      start_date: startDate,
      end_date: endDate,
      granularity: 'day',
      timezone: 'Asia/Shanghai',
    }).toString()}`;

    const raw = await requestJson(source.baseUrl, source.apiKey, path);
    const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const points = Array.isArray(data.data) ? data.data : [];
    const results: Omit<AiUsagePlatformDailyStatRow, 'sourceId'>[] = [];
    const today = formatDate(new Date());

    for (const point of points) {
      const entry = point && typeof point === 'object' ? point as Record<string, unknown> : {};
      const day = String(entry.date || '');
      if (!day || day >= today) continue;

      results.push({
        day,
        requests: toNumber(entry.requests),
        tokens: toBigInt(entry.tokens),
        cost: toNumber(entry.cost),
        updatedAt: BigInt(Date.now()),
      });
    }

    return results;
  } catch (error) {
    console.error(`[migration] 平台数据拉取失败:`, error);
    return [];
  }
}

async function fetchModelStatsFromSource(
  source: MigrationSource,
  startDate: string,
  endDate: string
): Promise<Omit<AiUsageModelDailyStatRow, 'sourceId'>[]> {
  console.log(`[migration] 拉取模型数据: ${startDate} -> ${endDate}`);

  const results: Omit<AiUsageModelDailyStatRow, 'sourceId'>[] = [];
  const start = new Date(startDate);
  const end = new Date(endDate);
  const today = formatDate(new Date());

  // 逐天拉取（models 接口只支持单日查询）
  const days: string[] = [];
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const day = formatDate(d);
    if (day < today) days.push(day);
  }

  for (const day of days) {
    try {
      const path = `/admin/dashboard/models?${new URLSearchParams({
        start_date: day,
        end_date: day,
      }).toString()}`;

      const raw = await requestJson(source.baseUrl, source.apiKey, path);
      const data = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
      const models = Array.isArray(data.models) ? data.models : [];

      for (const modelData of models) {
        const entry = modelData && typeof modelData === 'object' ? modelData as Record<string, unknown> : {};
        const model = String(entry.model || '');
        if (!model) continue;

        const inputTokens = toBigInt(entry.input_tokens);
        const outputTokens = toBigInt(entry.output_tokens);
        const cacheCreationTokens = toBigInt(entry.cache_creation_tokens);
        const cacheReadTokens = toBigInt(entry.cache_read_tokens);
        const totalTokens = inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens;

        results.push({
          day,
          model,
          requests: toNumber(entry.requests),
          inputTokens,
          outputTokens,
          cacheCreationTokens,
          cacheReadTokens,
          totalTokens,
          cost: toNumber(entry.cost),
          actualCost: toNumber(entry.actual_cost),
          updatedAt: BigInt(Date.now()),
        });
      }
    } catch (error) {
      console.error(`[migration] 模型数据 ${day} 拉取失败:`, error);
    }
  }

  return results;
}

// ============================================================================
// 数据合并函数（取最新 updatedAt）
// ============================================================================

function mergeDailyStats(
  oldData: Omit<AiUsageDailyStatRow, 'sourceId'>[],
  localData: AiUsageDailyStatRow[]
): Omit<AiUsageDailyStatRow, 'sourceId'>[] {
  const map = new Map<string, Omit<AiUsageDailyStatRow, 'sourceId'>>();

  for (const row of localData) {
    const key = `${row.keyId}-${row.day}`;
    map.set(key, row);
  }

  for (const row of oldData) {
    const key = `${row.keyId}-${row.day}`;
    const existing = map.get(key);

    if (!existing || row.updatedAt > existing.updatedAt) {
      map.set(key, row);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.day.localeCompare(b.day));
}

function mergeHourlyStats(
  oldData: Omit<AiUsageHourlyStatRow, 'sourceId'>[],
  localData: AiUsageHourlyStatRow[]
): Omit<AiUsageHourlyStatRow, 'sourceId'>[] {
  const map = new Map<string, Omit<AiUsageHourlyStatRow, 'sourceId'>>();

  for (const row of localData) {
    const key = `${row.keyId}-${row.bucket}`;
    map.set(key, row);
  }

  for (const row of oldData) {
    const key = `${row.keyId}-${row.bucket}`;
    const existing = map.get(key);

    if (!existing || row.updatedAt > existing.updatedAt) {
      map.set(key, row);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.bucket.localeCompare(b.bucket));
}

function mergeAccountStats(
  oldData: Omit<AiUsageAccountDailyStatRow, 'sourceId'>[],
  localData: AiUsageAccountDailyStatRow[]
): Omit<AiUsageAccountDailyStatRow, 'sourceId'>[] {
  const map = new Map<string, Omit<AiUsageAccountDailyStatRow, 'sourceId'>>();

  for (const row of localData) {
    const key = `${row.accountId}-${row.day}`;
    map.set(key, row);
  }

  for (const row of oldData) {
    const key = `${row.accountId}-${row.day}`;
    const existing = map.get(key);

    if (!existing || row.updatedAt > existing.updatedAt) {
      map.set(key, row);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.day.localeCompare(b.day));
}

function mergePlatformStats(
  oldData: Omit<AiUsagePlatformDailyStatRow, 'sourceId'>[],
  localData: AiUsagePlatformDailyStatRow[]
): Omit<AiUsagePlatformDailyStatRow, 'sourceId'>[] {
  const map = new Map<string, Omit<AiUsagePlatformDailyStatRow, 'sourceId'>>();

  for (const row of localData) {
    map.set(row.day, row);
  }

  for (const row of oldData) {
    const existing = map.get(row.day);

    if (!existing || row.updatedAt > existing.updatedAt) {
      map.set(row.day, row);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.day.localeCompare(b.day));
}

function mergeModelStats(
  oldData: Omit<AiUsageModelDailyStatRow, 'sourceId'>[],
  localData: AiUsageModelDailyStatRow[]
): Omit<AiUsageModelDailyStatRow, 'sourceId'>[] {
  const map = new Map<string, Omit<AiUsageModelDailyStatRow, 'sourceId'>>();

  for (const row of localData) {
    const key = `${row.day}-${row.model}`;
    map.set(key, row);
  }

  for (const row of oldData) {
    const key = `${row.day}-${row.model}`;
    const existing = map.get(key);

    if (!existing || row.updatedAt > existing.updatedAt) {
      map.set(key, row);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.day.localeCompare(b.day));
}

// ============================================================================
// 工具函数
// ============================================================================

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatHour(date: Date): string {
  const dateStr = formatDate(date);
  const hour = String(date.getHours()).padStart(2, '0');
  return `${dateStr} ${hour}:00`;
}

function toNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toBigInt(value: unknown): bigint {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? BigInt(Math.floor(parsed)) : BigInt(0);
}
