import type { Telemetry } from '@/app/netdash/v2/telemetry';
import type { NetDashResponse } from '@/app/server/netdash-dashboard.server';
import type { NetDashTrends } from '@/app/server/netdash-metrics.server';

const key = (mac: string) => mac.replace(/[:-]/g, '').toLowerCase();
const colonMac = (mac: string) => mac.trim().replace(/-/g, ':').toUpperCase();
const percent = (value?: number | null) => value == null ? undefined : value <= 1 ? value * 100 : value;

/** 仅对完整的上、下行均速序列积分。缺桶时不显示估计值。 */
export function dailyBytes(trends: NetDashTrends) {
  // rangeEnd 对应还在采集的当前桶，从它前面取满 24 小时。
  const count = 86_400_000 / trends.bucketMs;
  const up = trends.series['router.wan.up']?.slice(-count - 1, -1);
  const down = trends.series['router.wan.down']?.slice(-count - 1, -1);
  if (!up || !down || up.length !== count || down.length !== count) return;
  let bytes = 0;
  for (let i = 0; i < up.length; i++) {
    const a = up[i], b = down[i];
    if (a.t !== b.t || a.t !== trends.rangeEnd - (count - i) * trends.bucketMs || a.v == null || b.v == null) return;
    bytes += (a.v + b.v) * trends.bucketMs / 1000;
  }
  return bytes;
}

export function telemetryClients(data: NetDashResponse) {
  const leases = new Map(data.nikki.data?.devices.map(client => [key(client.mac), client]));
  const owners = data.deviceOwners;
  const personById = new Map((owners?.people ?? []).map(person => [person.id, person]));
  const assignments = owners?.assignments ?? {};
  return (data.xiaomi.data?.devices ?? []).map(client => {
    const lease = leases.get(key(client.mac));
    const ownerId = assignments[colonMac(client.mac)];
    const owner = ownerId ? personById.get(ownerId) : undefined;
    return {
      id: client.id, name: client.name, ip: lease?.ip ?? '', mac: client.mac,
      managed: lease?.effectiveManaged,
      online: !!lease?.online || client.onlineSeconds != null ||
        (client.downloadBytesPerSecond ?? 0) + (client.uploadBytesPerSecond ?? 0) > 0,
      up: client.uploadBytesPerSecond ?? undefined, down: client.downloadBytesPerSecond ?? undefined,
      ownerId: owner?.id, ownerName: owner?.name, ownerColor: owner?.color,
    };
  });
}

/** NetDash 的 xiaomi 字段同时承载 OpenWrt 与小米路由器。内部速率统一为 B/s。 */
export function toTelemetry(
  data: NetDashResponse,
  paused: boolean,
  stale: boolean,
  volume?: number,
  canEdit?: boolean,
): Telemetry {
  const router = data.xiaomi.data;
  const metrics = router?.metrics;
  const wan = data.config.enabledSections['wan-traffic'] && router;
  const history = wan ? (wan.wanHistory?.length ? wan.wanHistory : wan.history) : [];
  const proxy = data.nikki.data;
  const dns = data.chinadns.data;
  return {
    canEdit,
    deviceOwners: data.deviceOwners,
    sampledAt: router?.updatedAt ?? data.updatedAt,
    paused, stale: stale || (!data.xiaomi.ok && !data.xiaomi.disabled), disabled: !!data.xiaomi.disabled,
    source: data.router.label,
    model: router?.hardware ?? undefined, firmware: router?.firmware ?? undefined,
    uptime: metrics?.uptimeSeconds ?? undefined, temperature: metrics?.temperature ?? undefined,
    cpu: percent(metrics?.cpuLoad), memory: percent(metrics?.memoryUsage),
    connections: metrics?.connectionCount ?? undefined, online: metrics?.onlineDevices ?? undefined,
    up: wan ? metrics?.uploadBytesPerSecond ?? undefined : undefined,
    down: wan ? metrics?.downloadBytesPerSecond ?? undefined : undefined,
    volumeBytes: wan ? volume : undefined,
    history: history.flatMap(({timestamp, upload, download}) => upload == null || download == null
      ? [] : [{at: timestamp, up: upload, down: download}]),
    demo: data.demo,
    clients: telemetryClients(data),
    proxy: proxy ? {enabled: proxy.enabled, version: proxy.coreVersion ?? 'Nikki'} : undefined,
    dns: [dns?.running && 'ChinaDNS', data.adguard.data?.status?.running && 'AdGuard'].filter(Boolean).join(' + ') || '—',
    rules: dns?.running ? dns.gfwlistCount : undefined,
    cacheHit: data.adguard.data?.queryQuality?.cacheHitRate,
    pings: (data.serviceTests.data?.services ?? []).map(({id, name, host, current}) => ({
      id, label: name, host, latencyMs: current?.ok ? current.totalMs : undefined,
      lost: current ? !current.ok : undefined,
    })),
    timeline: data.config.showAnomalyCenter && data.config.enabledSections['anomaly-center']
      ? data.anomalyHistory.map(({id, lastSeenAt, title, severity}) => ({id, lastSeenAt, title, severity})) : [],
    events: data.config.showAnomalyCenter && data.config.enabledSections['anomaly-center']
      ? data.anomalies.map(({id, timestamp, severity, title}) => ({
        id, severity, message: title, time: new Date(timestamp).toLocaleTimeString('zh-CN', {hour12: false}),
      })) : [],
  };
}
