import type { Prisma } from '@/generated/sqlite';

import type { DatabaseClient, JsonValue } from '@/app/server/repositories/types';

/** NetDash 领域：配置、设备、时序采样、异常事件与网络服务探测。 */

export interface NetDashDeviceRow {
  deviceKey: string;
  mac: string;
  name: string;
  ipAddress: string;
  vendor: string;
  seenIkuai: boolean;
  seenSurge: boolean;
  managed: boolean | null;
  actuallyManaged: boolean | null;
  firstSeenAt: bigint;
  lastSeenAt: bigint;
}

export interface NetDashDeviceAliasRow {
  deviceKey: string;
  name: string;
  updatedAt: bigint;
}

export interface DeviceSightingInput {
  deviceKey: string;
  mac: string;
  name: string;
  ipAddress: string;
  vendor: string;
  seenOnIKuai: boolean;
  seenOnSurge: boolean;
  managed: boolean | null;
  actuallyManaged: boolean | null;
}

export interface MetricSampleInput {
  series: string;
  sampleAt: bigint;
  value: number;
}

export interface AnomalyEventRow {
  id: number;
  ruleId: string;
  service: string;
  severity: string;
  title: string;
  evidence: string;
  entity: string;
  startedAt: bigint;
  lastSeenAt: bigint;
  endedAt: bigint | null;
  occurrences: number;
  notificationAttemptedAt: bigint | null;
  notifiedAt: bigint | null;
}

export interface ServiceProbeRow {
  id: number;
  serviceId: string;
  timestamp: bigint;
  ok: boolean;
  status: number | null;
  dnsMs: number;
  httpsMs: number;
  totalMs: number;
  address: string | null;
  error: string | null;
}

function mapDeviceRow(row: {
  deviceKey: string;
  mac: string;
  name: string;
  ipAddress: string;
  vendor: string;
  seenIkuai: boolean;
  seenSurge: boolean;
  managed: boolean | null;
  actuallyManaged: boolean | null;
  firstSeenAt: bigint;
  lastSeenAt: bigint;
}): NetDashDeviceRow {
  return { ...row };
}

function mapAnomalyRow(row: {
  id: number;
  ruleId: string;
  service: string;
  severity: string;
  title: string;
  evidence: string;
  entity: string;
  startedAt: bigint;
  lastSeenAt: bigint;
  endedAt: bigint | null;
  occurrences: number;
  notificationAttemptedAt: bigint | null;
  notifiedAt: bigint | null;
}): AnomalyEventRow {
  return { ...row };
}

function mapProbeRow(row: {
  id: number;
  serviceId: string;
  timestamp: bigint;
  ok: boolean;
  status: number | null;
  dnsMs: number;
  httpsMs: number;
  totalMs: number;
  address: string | null;
  error: string | null;
}): ServiceProbeRow {
  return { ...row };
}

function isIpLikeName(value: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.trim());
}

function isUsefulDeviceName(value: string): boolean {
  const name = value.trim();
  return Boolean(name) && name !== '未知设备' && name !== '未命名设备' && !isIpLikeName(name);
}

export class NetDashRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ---- 配置 ----

  async getConfigJson(key: string): Promise<JsonValue | null> {
    const row = await this.db.netDashConfig.findUnique({ where: { key } });
    return (row?.value as JsonValue | undefined) ?? null;
  }

  async upsertConfigJson(key: string, value: JsonValue): Promise<void> {
    await this.db.netDashConfig.upsert({
      where: { key },
      create: { key, value: value as Prisma.InputJsonValue, updatedAt: BigInt(Date.now()) },
      update: { value: value as Prisma.InputJsonValue, updatedAt: BigInt(Date.now()) },
    });
  }

  // ---- 设备与别名 ----

  async findDevicesByKeys(keys: string[]): Promise<NetDashDeviceRow[]> {
    if (keys.length === 0) return [];
    const rows = await this.db.netDashDevice.findMany({ where: { deviceKey: { in: keys } } });
    return rows.map(mapDeviceRow);
  }

  /**
   * 批量 upsert 设备快照（事务内执行，保持原子性）。
   * 传入 minTouchIntervalMs > 0 时，若属性无变化且距上次更新不足该间隔则跳过写库，降低高频写放大。
   */
  async upsertDeviceSightings(
    sightings: DeviceSightingInput[],
    now: bigint,
    options?: { minTouchIntervalMs?: number },
  ): Promise<void> {
    const deviceKeys = [...new Set(sightings.map((device) => device.deviceKey).filter(Boolean))];
    if (deviceKeys.length === 0) return;
    const existingRows = await this.findDevicesByKeys(deviceKeys);
    const existingByKey = new Map(existingRows.map((device) => [device.deviceKey, device]));
    const minTouchInterval = BigInt(Math.max(0, options?.minTouchIntervalMs ?? 0));

    const ops = [];
    for (const device of sightings) {
      if (!device.deviceKey) continue;
      const existing = existingByKey.get(device.deviceKey);
      const name = isUsefulDeviceName(device.name)
        ? device.name.trim()
        : existing?.name && existing.name !== existing.ipAddress
          ? existing.name
          : '未命名设备';
      const mac = device.mac.trim() || existing?.mac || '';
      const ipAddress = device.ipAddress.trim() || existing?.ipAddress || '';
      const vendor = device.vendor.trim() || existing?.vendor || '';
      const nextSeenIkuai = Boolean(existing?.seenIkuai || device.seenOnIKuai);
      const nextSeenSurge = Boolean(existing?.seenSurge || device.seenOnSurge);
      const nextManaged = device.managed ?? existing?.managed ?? null;
      const nextActuallyManaged = device.actuallyManaged ?? existing?.actuallyManaged ?? null;

      if (
        existing
        && minTouchInterval > BigInt(0)
        && now - existing.lastSeenAt < minTouchInterval
        && existing.mac === mac
        && existing.name === name
        && existing.ipAddress === ipAddress
        && existing.vendor === vendor
        && existing.seenIkuai === nextSeenIkuai
        && existing.seenSurge === nextSeenSurge
        && existing.managed === nextManaged
        && existing.actuallyManaged === nextActuallyManaged
      ) {
        continue;
      }

      ops.push(
        this.db.netDashDevice.upsert({
          where: { deviceKey: device.deviceKey },
          create: {
            deviceKey: device.deviceKey,
            mac,
            name,
            ipAddress,
            vendor,
            seenIkuai: device.seenOnIKuai,
            seenSurge: device.seenOnSurge,
            managed: device.managed,
            actuallyManaged: device.actuallyManaged,
            firstSeenAt: now,
            lastSeenAt: now,
          },
          update: {
            mac,
            name,
            ipAddress,
            vendor,
            seenIkuai: nextSeenIkuai,
            seenSurge: nextSeenSurge,
            managed: nextManaged,
            actuallyManaged: nextActuallyManaged,
            lastSeenAt: now,
          },
        }),
      );
    }

    if (ops.length === 0) return;
    await this.db.$transaction(ops);
  }

  async findAliasesByKeys(keys: string[]): Promise<NetDashDeviceAliasRow[]> {
    if (keys.length === 0) return [];
    const rows = await this.db.netDashDeviceAlias.findMany({
      where: { deviceKey: { in: keys } },
      select: { deviceKey: true, name: true, updatedAt: true },
    });
    return rows.map((row) => ({ ...row }));
  }

  /** 重命名设备（设备不存在时返回 false）。 */
  async renameDevice(key: string, name: string): Promise<boolean> {
    const device = await this.db.netDashDevice.findUnique({
      where: { deviceKey: key },
      select: { deviceKey: true },
    });
    if (!device) return false;
    const now = BigInt(Date.now());
    await this.db.netDashDeviceAlias.upsert({
      where: { deviceKey: key },
      create: { deviceKey: key, name, updatedAt: now },
      update: { name, updatedAt: now },
    });
    return true;
  }

  // ---- 时序采样 ----

  async createMetricSamples(samples: MetricSampleInput[]): Promise<void> {
    if (samples.length === 0) return;
    // SQLite 不支持 createMany.skipDuplicates（provider 专属能力），
    // 分批按 (series, sampleAt) 查询已存在样本并去重后再插入；并发冲突时回退逐条幂等写入。
    const unique = new Map<string, MetricSampleInput>();
    for (const sample of samples) {
      unique.set(`${sample.series}\u0000${sample.sampleAt.toString()}`, sample);
    }
    const entries = [...unique.entries()];
    const existingKeys = new Set<string>();
    const CHUNK_SIZE = 100;
    for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
      const chunk = entries.slice(i, i + CHUNK_SIZE);
      const existing = await this.db.netDashMetricSample.findMany({
        where: {
          OR: chunk.map(([, sample]) => ({ series: sample.series, sampleAt: sample.sampleAt })),
        },
        select: { series: true, sampleAt: true },
      });
      for (const row of existing) {
        existingKeys.add(`${row.series}\u0000${row.sampleAt.toString()}`);
      }
    }
    const toInsert = entries
      .filter(([key]) => !existingKeys.has(key))
      .map(([, sample]) => sample);
    if (toInsert.length === 0) return;
    try {
      await this.db.netDashMetricSample.createMany({ data: toInsert });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code !== 'P2002') throw error;
      for (const sample of toInsert) {
        try {
          await this.db.netDashMetricSample.create({ data: sample });
        } catch (inner) {
          if ((inner as { code?: string } | null)?.code !== 'P2002') throw inner;
        }
      }
    }
  }

  async deleteMetricSamplesOlderThan(cutoff: bigint): Promise<void> {
    await this.db.netDashMetricSample.deleteMany({ where: { sampleAt: { lt: cutoff } } });
  }

  async listMetricSamplesSince(cutoff: bigint): Promise<Array<{ series: string; sampleAt: bigint; value: number }>> {
    return this.db.netDashMetricSample.findMany({
      where: { sampleAt: { gte: cutoff } },
      orderBy: { sampleAt: 'asc' },
      select: { series: true, sampleAt: true, value: true },
    });
  }

  /** 按 series 白名单查询采样（小时级聚合等定向读取，避免全表扫描）。 */
  async listMetricSamplesForSeries(
    series: string[],
    cutoff: bigint,
  ): Promise<Array<{ series: string; sampleAt: bigint; value: number }>> {
    if (series.length === 0) return [];
    return this.db.netDashMetricSample.findMany({
      where: { series: { in: series }, sampleAt: { gte: cutoff } },
      orderBy: { sampleAt: 'asc' },
      select: { series: true, sampleAt: true, value: true },
    });
  }

  // ---- 异常事件 ----

  async listOpenAnomalyEvents(): Promise<AnomalyEventRow[]> {
    const rows = await this.db.netDashAnomalyEvent.findMany({
      where: { endedAt: null },
      orderBy: { lastSeenAt: 'asc' },
    });
    return rows.map(mapAnomalyRow);
  }

  async updateAnomalyEvent(
    id: number,
    patch: Partial<{
      lastSeenAt: bigint;
      severity: string;
      title: string;
      evidence: string;
      endedAt: bigint | null;
      notificationAttemptedAt: bigint | null;
      notifiedAt: bigint | null;
    }>,
  ): Promise<void> {
    await this.db.netDashAnomalyEvent.update({ where: { id }, data: patch });
  }

  async findPreviousClosedAnomaly(
    ruleId: string,
    entity: string,
    service?: string,
  ): Promise<{ occurrences: number } | null> {
    return this.db.netDashAnomalyEvent.findFirst({
      where: {
        ruleId,
        entity,
        ...(service ? { service } : {}),
        endedAt: { not: null },
      },
      orderBy: { endedAt: 'desc' },
      select: { occurrences: true },
    });
  }

  async createAnomalyEvent(data: {
    ruleId: string;
    service: string;
    severity: string;
    title: string;
    evidence: string;
    entity: string;
    startedAt: bigint;
    lastSeenAt: bigint;
    occurrences: number;
  }): Promise<AnomalyEventRow> {
    const row = await this.db.netDashAnomalyEvent.create({ data });
    return mapAnomalyRow(row);
  }

  async listPendingCriticalAnomalyNotifications(
    retryBefore: bigint,
    limit = 20,
  ): Promise<AnomalyEventRow[]> {
    const rows = await this.db.netDashAnomalyEvent.findMany({
      where: {
        endedAt: null,
        severity: 'critical',
        notifiedAt: null,
        OR: [
          { notificationAttemptedAt: null },
          { notificationAttemptedAt: { lte: retryBefore } },
        ],
      },
      orderBy: { startedAt: 'asc' },
      take: limit,
    });
    return rows.map(mapAnomalyRow);
  }

  async claimAnomalyNotification(
    id: number,
    attemptedAt: bigint,
    retryBefore: bigint,
  ): Promise<boolean> {
    const result = await this.db.netDashAnomalyEvent.updateMany({
      where: {
        id,
        endedAt: null,
        severity: 'critical',
        notifiedAt: null,
        OR: [
          { notificationAttemptedAt: null },
          { notificationAttemptedAt: { lte: retryBefore } },
        ],
      },
      data: { notificationAttemptedAt: attemptedAt },
    });
    return result.count === 1;
  }

  async markAnomalyNotificationsSent(ids: number[], notifiedAt: bigint): Promise<void> {
    if (ids.length === 0) return;
    await this.db.netDashAnomalyEvent.updateMany({
      where: { id: { in: ids }, notifiedAt: null },
      data: { notifiedAt },
    });
  }

  async deleteClosedAnomalyEventsOlderThan(cutoff: bigint): Promise<void> {
    await this.db.netDashAnomalyEvent.deleteMany({
      where: { endedAt: { not: null, lt: cutoff } },
    });
  }

  async listRecentAnomalyEvents(limit: number): Promise<AnomalyEventRow[]> {
    // 显式拆分未结束与已结束查询，避免 PostgreSQL 的 ASC NULLS LAST 把活跃异常挤出分页。
    const [openRows, closedRows] = await Promise.all([
      this.db.netDashAnomalyEvent.findMany({
        where: { endedAt: null },
        orderBy: { lastSeenAt: 'desc' },
        take: limit,
      }),
      this.db.netDashAnomalyEvent.findMany({
        where: { endedAt: { not: null } },
        orderBy: { lastSeenAt: 'desc' },
        take: limit,
      }),
    ]);
    return [...openRows, ...closedRows].slice(0, limit).map(mapAnomalyRow);
  }

  // ---- 网络服务探测 ----

  async listServiceProbesSince(cutoff: bigint): Promise<ServiceProbeRow[]> {
    const rows = await this.db.netDashServiceProbe.findMany({
      where: { timestamp: { gte: cutoff } },
      orderBy: { timestamp: 'asc' },
    });
    return rows.map(mapProbeRow);
  }

  async createServiceProbes(rows: Array<{
    serviceId: string;
    timestamp: bigint;
    ok: boolean;
    status: number | null;
    dnsMs: number;
    httpsMs: number;
    totalMs: number;
    address: string | null;
    error: string | null;
  }>): Promise<void> {
    if (rows.length === 0) return;
    await this.db.netDashServiceProbe.createMany({ data: rows });
  }

  async deleteServiceProbesOlderThan(cutoff: bigint): Promise<void> {
    await this.db.netDashServiceProbe.deleteMany({ where: { timestamp: { lt: cutoff } } });
  }
}
