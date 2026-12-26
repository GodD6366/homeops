import { createHash } from 'node:crypto';

export interface SyncTable {
  table: string;
  delegate: string;
  hasSequence?: boolean;
  incrementalById?: boolean;
}

/** 父表优先；清理目标库时必须倒序执行。 */
export const SYNC_TABLES: readonly SyncTable[] = [
  { table: 'instance_owners', delegate: 'instanceOwner' },
  { table: 'ai_config', delegate: 'aIConfig', hasSequence: true },
  { table: 'app_configs', delegate: 'appConfig' },
  { table: 'ai_usage_key_policies', delegate: 'aiUsageKeyPolicy' },
  { table: 'ai_usage_daily_stats', delegate: 'aiUsageDailyStat', hasSequence: true },
  { table: 'ai_usage_hourly_stats', delegate: 'aiUsageHourlyStat', hasSequence: true },
  { table: 'ai_usage_platform_daily_stats', delegate: 'aiUsagePlatformDailyStat', hasSequence: true },
  { table: 'ai_usage_account_daily_stats', delegate: 'aiUsageAccountDailyStat', hasSequence: true },
  { table: 'ai_usage_model_daily_stats', delegate: 'aiUsageModelDailyStat', hasSequence: true },
  { table: 'webhook_configs', delegate: 'webhookConfig', hasSequence: true },
  { table: 'webhook_records', delegate: 'webhookRecord', hasSequence: true },
  { table: 'webhook_clients', delegate: 'webhookClient', hasSequence: true },
  { table: 'awtrix_rules', delegate: 'awtrixRule', hasSequence: true },
  { table: 'awtrix_market_rules', delegate: 'awtrixMarketRule' },
  { table: 'netdash_configs', delegate: 'netDashConfig' },
  { table: 'netdash_devices', delegate: 'netDashDevice' },
  { table: 'netdash_device_aliases', delegate: 'netDashDeviceAlias' },
  {
    table: 'netdash_metric_samples',
    delegate: 'netDashMetricSample',
    hasSequence: true,
    incrementalById: true,
  },
  { table: 'netdash_anomaly_events', delegate: 'netDashAnomalyEvent', hasSequence: true },
  { table: 'netdash_service_probes', delegate: 'netDashServiceProbe', hasSequence: true },
  { table: 'api_tokens', delegate: 'apiToken', hasSequence: true },
  { table: 'recovery_codes', delegate: 'recoveryCode', hasSequence: true },
  { table: 'User', delegate: 'user' },
  { table: 'Session', delegate: 'session' },
  { table: 'Account', delegate: 'account' },
  { table: 'Verification', delegate: 'verification' },
] as const;

type Delegate = {
  findMany: () => Promise<unknown[]>;
  deleteMany: (args?: unknown) => Promise<unknown>;
  createMany: (args: { data: unknown[] }) => Promise<unknown>;
};

export type SyncTransaction = Record<string, unknown> & {
  $executeRawUnsafe: (query: string) => Promise<unknown>;
  $queryRawUnsafe: (query: string) => Promise<unknown>;
};

export type DatabaseSnapshot = Map<string, unknown[]>;

function canonicalize(value: unknown): unknown {
  if (typeof value === 'bigint') return { $type: 'bigint', value: value.toString() };
  if (value instanceof Date) return { $type: 'date', value: value.toISOString() };
  if (Buffer.isBuffer(value)) return { $type: 'buffer', value: value.toString('base64') };
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

export function stableSerialize(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function hashRows(rows: readonly unknown[]): string {
  const normalizedRows = rows.map(stableSerialize).sort();
  const hash = createHash('sha256');
  for (const row of normalizedRows) hash.update(row).update('\n');
  return hash.digest('hex');
}

interface IdentifiedRow {
  id: number;
}

function identifiedRow(row: unknown, table: string): IdentifiedRow {
  if (!row || typeof row !== 'object' || typeof (row as { id?: unknown }).id !== 'number') {
    throw new Error(`增量表 ${table} 存在无效整数 ID`);
  }
  return row as IdentifiedRow;
}

export function diffRowsById(
  table: string,
  sourceRows: readonly unknown[],
  targetRows: readonly unknown[],
): { deleteIds: number[]; createRows: unknown[] } {
  const source = new Map(sourceRows.map((row) => {
    const identified = identifiedRow(row, table);
    return [identified.id, { row, serialized: stableSerialize(row) }];
  }));
  const target = new Map(targetRows.map((row) => {
    const identified = identifiedRow(row, table);
    return [identified.id, stableSerialize(row)];
  }));
  const deleteIds: number[] = [];
  const createRows: unknown[] = [];

  for (const [id, targetSerialized] of target) {
    const sourceRow = source.get(id);
    if (!sourceRow || sourceRow.serialized !== targetSerialized) deleteIds.push(id);
  }
  for (const [id, sourceRow] of source) {
    if (target.get(id) !== sourceRow.serialized) createRows.push(sourceRow.row);
  }
  return { deleteIds, createRows };
}

function getDelegate(transaction: SyncTransaction, table: SyncTable): Delegate {
  const delegate = transaction[table.delegate] as Delegate | undefined;
  if (!delegate || typeof delegate.findMany !== 'function') {
    throw new Error(`数据库 schema 缺少表 ${table.table} (${table.delegate})`);
  }
  return delegate;
}

export async function readSnapshot(transaction: SyncTransaction): Promise<DatabaseSnapshot> {
  const snapshot: DatabaseSnapshot = new Map();
  for (const table of SYNC_TABLES) {
    snapshot.set(table.table, await getDelegate(transaction, table).findMany());
  }
  return snapshot;
}

export function summarizeSnapshot(snapshot: DatabaseSnapshot): Record<string, { count: number; sha256: string }> {
  return Object.fromEntries(
    SYNC_TABLES.map(({ table }) => {
      const rows = snapshot.get(table);
      if (!rows) throw new Error(`快照缺少表 ${table}`);
      return [table, { count: rows.length, sha256: hashRows(rows) }];
    }),
  );
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

async function resetSequence(transaction: SyncTransaction, table: string): Promise<void> {
  const quotedTable = quoteIdentifier(table);
  await transaction.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE(MAX("id"), 1), COUNT(*) > 0) FROM ${quotedTable}`,
  );
}

async function reconcileIncrementalTable(
  delegate: Delegate,
  table: SyncTable,
  sourceRows: unknown[],
  targetRows: unknown[],
  chunkSize: number,
): Promise<void> {
  const { deleteIds, createRows } = diffRowsById(table.table, sourceRows, targetRows);
  for (let offset = 0; offset < deleteIds.length; offset += chunkSize) {
    await delegate.deleteMany({ where: { id: { in: deleteIds.slice(offset, offset + chunkSize) } } });
  }
  for (let offset = 0; offset < createRows.length; offset += chunkSize) {
    await delegate.createMany({ data: createRows.slice(offset, offset + chunkSize) });
  }
}

export async function replacePostgresSnapshot(
  transaction: SyncTransaction,
  snapshot: DatabaseSnapshot,
  chunkSize = 500,
): Promise<Record<string, { count: number; sha256: string }>> {
  const lockRows = await transaction.$queryRawUnsafe(
    "SELECT pg_try_advisory_xact_lock(hashtext('homeops-sqlite-postgresql-mirror')) AS locked",
  ) as Array<{ locked?: boolean }>;
  if (lockRows[0]?.locked !== true) throw new Error('另一个 PostgreSQL 同步事务正在运行');

  const incrementalTargets = new Map<string, unknown[]>();
  for (const table of SYNC_TABLES.filter(({ incrementalById }) => incrementalById)) {
    incrementalTargets.set(table.table, await getDelegate(transaction, table).findMany());
  }

  for (const table of [...SYNC_TABLES].reverse()) {
    if (table.incrementalById) continue;
    await getDelegate(transaction, table).deleteMany({});
  }

  for (const table of SYNC_TABLES) {
    const rows = snapshot.get(table.table);
    if (!rows) throw new Error(`快照缺少表 ${table.table}`);
    const delegate = getDelegate(transaction, table);
    if (table.incrementalById) {
      await reconcileIncrementalTable(
        delegate,
        table,
        rows,
        incrementalTargets.get(table.table) ?? [],
        chunkSize,
      );
    } else {
      for (let offset = 0; offset < rows.length; offset += chunkSize) {
        await delegate.createMany({ data: rows.slice(offset, offset + chunkSize) });
      }
    }
    if (table.hasSequence) await resetSequence(transaction, table.table);
  }

  const targetSnapshot = await readSnapshot(transaction);
  const sourceSummary = summarizeSnapshot(snapshot);
  const targetSummary = summarizeSnapshot(targetSnapshot);
  for (const table of SYNC_TABLES) {
    const source = sourceSummary[table.table];
    const target = targetSummary[table.table];
    if (source.count !== target.count || source.sha256 !== target.sha256) {
      throw new Error(
        `表 ${table.table} 校验失败: source=${source.count}/${source.sha256}, target=${target.count}/${target.sha256}`,
      );
    }
  }
  return targetSummary;
}
