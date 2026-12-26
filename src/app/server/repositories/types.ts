import type { PrismaClient as SqlitePrismaClient } from '@/generated/sqlite';

/**
 * 运行时数据库客户端类型。
 *
 * 两套生成客户端（sqlite / postgresql）模型结构完全一致（由 schema parity 测试保证），
 * 因此以 SQLite 生成客户端作为唯一类型来源，只暴露模型 delegate 与 $transaction，
 * 避免两套 PrismaClient 在构造参数、$transaction 隔离级别等类型上的差异。
 * 工厂在实例化时做一次受控断言（见 database.ts）。
 */
export interface DatabaseClient {
  instanceOwner: SqlitePrismaClient['instanceOwner'];
  user: SqlitePrismaClient['user'];
  session: SqlitePrismaClient['session'];
  account: SqlitePrismaClient['account'];
  verification: SqlitePrismaClient['verification'];
  apiToken: SqlitePrismaClient['apiToken'];
  recoveryCode: SqlitePrismaClient['recoveryCode'];
  webhookClient: SqlitePrismaClient['webhookClient'];
  aIConfig: SqlitePrismaClient['aIConfig'];
  webhookRecord: SqlitePrismaClient['webhookRecord'];
  webhookConfig: SqlitePrismaClient['webhookConfig'];
  awtrixRule: SqlitePrismaClient['awtrixRule'];
  awtrixMarketRule: SqlitePrismaClient['awtrixMarketRule'];
  netDashConfig: SqlitePrismaClient['netDashConfig'];
  netDashDevice: SqlitePrismaClient['netDashDevice'];
  netDashDeviceAlias: SqlitePrismaClient['netDashDeviceAlias'];
  netDashMetricSample: SqlitePrismaClient['netDashMetricSample'];
  netDashAnomalyEvent: SqlitePrismaClient['netDashAnomalyEvent'];
  netDashServiceProbe: SqlitePrismaClient['netDashServiceProbe'];
  aiUsageKeyPolicy: SqlitePrismaClient['aiUsageKeyPolicy'];
  aiUsageDailyStat: SqlitePrismaClient['aiUsageDailyStat'];
  aiUsageHourlyStat: SqlitePrismaClient['aiUsageHourlyStat'];
  aiUsagePlatformDailyStat: SqlitePrismaClient['aiUsagePlatformDailyStat'];
  aiUsageAccountDailyStat: SqlitePrismaClient['aiUsageAccountDailyStat'];
  aiUsageModelDailyStat: SqlitePrismaClient['aiUsageModelDailyStat'];
  appConfig: SqlitePrismaClient['appConfig'];
  $transaction: SqlitePrismaClient['$transaction'];
}

/** 跨 provider 通用的 JSON 类型（scopes 等集合统一存为 JSON）。 */
export type JsonPrimitive = string | number | boolean | null;
export type JsonObject = { [key: string]: JsonValue };
export type JsonArray = JsonValue[];
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
