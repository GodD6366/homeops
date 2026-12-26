import type { AdGuardDashboard } from '@/app/server/netdash-adguard.server';
import type { ChinaDnsStatus } from '@/app/server/netdash-chinadns.server';
import type {
  NetDashRuleId,
  NetDashRuleSeverity,
} from '@/app/server/netdash-config.server';
import type { NikkiDashboard } from '@/app/server/netdash-nikki.server';
import type { NetworkServiceMonitor } from '@/app/server/netdash-service-probe.server';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

export type NetDashService = 'router' | 'nikki' | 'chinadns' | 'adguard' | 'network';
export type NetDashSeverity = 'info' | 'warning' | 'critical';

export interface NetDashAnomaly {
  id: string;
  ruleId: NetDashRuleId;
  service: NetDashService;
  severity: NetDashSeverity;
  title: string;
  evidence: string;
  timestamp: number;
  entity: string | null;
}

export interface NetDashSource<T> {
  ok: boolean;
  disabled?: boolean;
  data: T | null;
  error: string | null;
}

export interface NetDashAnomalyInput {
  xiaomi?: NetDashSource<XiaomiRouterDashboard>;
  nikki?: NetDashSource<NikkiDashboard>;
  chinadns?: NetDashSource<ChinaDnsStatus>;
  adguard: NetDashSource<AdGuardDashboard>;
  serviceTests: NetDashSource<NetworkServiceMonitor>;
  now?: number;
}

const SEVERITY_ORDER: Record<NetDashSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  if (sorted.length === 0) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function isDynamicSpike(values: number[]): boolean {
  const valid = values.filter(Number.isFinite);
  if (valid.length < 12) return false;
  const latest = valid[valid.length - 1];
  const baseline = valid.slice(0, -1);
  const center = median(baseline);
  const mad = median(baseline.map((value) => Math.abs(value - center)));
  const threshold = 3 * Math.max(mad, Math.abs(center) * 0.05, 1);
  return latest > center + threshold;
}

function percent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function addSourceFailure<T>(
  anomalies: NetDashAnomaly[],
  service: NetDashService,
  source: NetDashSource<T> | undefined,
  now: number,
): void {
  if (!source || source.disabled || (source.ok && source.data)) return;
  const serviceName: Record<NetDashService, string> = {
    router: '主路由',
    nikki: 'Nikki 代理',
    chinadns: 'ChinaDNS-NG',
    adguard: 'AdGuard',
    network: '网络服务测试',
  };
  anomalies.push({
    id: `${service}-source-unavailable`,
    ruleId: 'source-health',
    service,
    severity: 'critical',
    title: `${serviceName[service]} 数据源不可用`,
    evidence: source.error ?? '服务没有返回有效数据',
    timestamp: now,
    entity: null,
  });
}

function detectRouter(
  source: NetDashSource<XiaomiRouterDashboard> | undefined,
  now: number,
): NetDashAnomaly[] {
  if (!source || source.disabled || !source.ok || !source.data) return [];
  const anomalies: NetDashAnomaly[] = [];
  const metrics = source.data.metrics;
  if (!metrics) return anomalies;

  if (metrics.cpuLoad != null && metrics.cpuLoad >= 85) {
    anomalies.push({
      id: 'router-cpu-high',
      ruleId: 'router-load',
      service: 'router',
      severity: metrics.cpuLoad >= 95 ? 'critical' : 'warning',
      title: '主路由 CPU 负载过高',
      evidence: `当前 CPU 负载 ${percent(metrics.cpuLoad)}`,
      timestamp: now,
      entity: 'cpu',
    });
  }

  if (metrics.memoryUsage != null && metrics.memoryUsage >= 0.9) {
    anomalies.push({
      id: 'router-memory-high',
      ruleId: 'router-load',
      service: 'router',
      severity: metrics.memoryUsage >= 0.96 ? 'critical' : 'warning',
      title: '主路由内存占用过高',
      evidence: `当前内存占用 ${percent(metrics.memoryUsage * 100)}`,
      timestamp: now,
      entity: 'memory',
    });
  }

  if (
    metrics.connectionCount != null
    && metrics.connectionLimit != null
    && metrics.connectionLimit > 0
  ) {
    const ratio = metrics.connectionCount / metrics.connectionLimit;
    if (ratio >= 0.8) {
      anomalies.push({
        id: 'router-conntrack-high',
        ruleId: 'router-load',
        service: 'router',
        severity: ratio >= 0.92 ? 'critical' : 'warning',
        title: '主路由连接表接近上限',
        evidence: `活跃连接 ${metrics.connectionCount.toLocaleString('zh-CN')} / ${metrics.connectionLimit.toLocaleString('zh-CN')}（${percent(ratio * 100)}）`,
        timestamp: now,
        entity: 'conntrack',
      });
    }
  }

  return anomalies;
}

function detectNikki(
  source: NetDashSource<NikkiDashboard> | undefined,
  now: number,
): NetDashAnomaly[] {
  if (!source || source.disabled || !source.ok || !source.data) return [];
  const anomalies: NetDashAnomaly[] = [];
  const data = source.data;
  if (!data.enabled) {
    anomalies.push({
      id: 'nikki-proxy-disabled',
      ruleId: 'nikki-status',
      service: 'nikki',
      severity: 'warning',
      title: 'Nikki 代理服务已停用',
      evidence: `当前接管模式：${data.mode}，代理总开关处于关闭状态`,
      timestamp: now,
      entity: 'proxy',
    });
  }
  const newDevices = data.devices.filter((device) => device.isNew && device.online);
  if (newDevices.length > 0) {
    const names = newDevices.slice(0, 3).map((d) => `${d.name}${d.ip ? ` (${d.ip})` : ''}`).join('、');
    anomalies.push({
      id: 'nikki-new-devices',
      ruleId: 'nikki-status',
      service: 'nikki',
      severity: 'info',
      title: `发现 ${newDevices.length} 台新接入在线设备`,
      evidence: `${names}${newDevices.length > 3 ? ` 等 ${newDevices.length} 台` : ''}（72 小时内首次出现且未加入代理白名单）`,
      timestamp: now,
      entity: 'new-devices',
    });
  }
  return anomalies;
}

function detectChinaDns(
  source: NetDashSource<ChinaDnsStatus> | undefined,
  now: number,
): NetDashAnomaly[] {
  if (!source || source.disabled || !source.ok || !source.data) return [];
  if (source.data.running) return [];
  return [{
    id: 'chinadns-stopped',
    ruleId: 'chinadns-status',
    service: 'chinadns',
    severity: 'critical',
    title: 'ChinaDNS-NG 进程已停止',
    evidence: `监听地址 ${source.data.listen || '未知'}，当前无活跃 PID`,
    timestamp: now,
    entity: 'process',
  }];
}

function detectNetworkServices(
  source: NetDashSource<NetworkServiceMonitor>,
): NetDashAnomaly[] {
  const data = source.data;
  if (source.disabled || !source.ok || !data) return [];
  const anomalies: NetDashAnomaly[] = [];
  for (const service of data.services) {
    const current = service.current;
    if (!current) continue;
    if (!current.ok) {
      const consecutiveFailures = service.history.slice(-2).every((point) => !point.ok);
      anomalies.push({
        id: `network-${service.id}-unavailable`,
        ruleId: 'network-services',
        service: 'network',
        severity: consecutiveFailures && service.history.length >= 2 ? 'critical' : 'warning',
        title: `${service.name} 访问失败`,
        evidence: current.error ?? 'DNS 或 HTTPS 请求失败',
        timestamp: current.timestamp,
        entity: service.id,
      });
      continue;
    }
    const okHistory = service.history.filter((point) => point.ok);
    const latencyHistory = okHistory.map((point) => point.totalMs);
    const recentTwoSlow = okHistory.length >= 2
      && okHistory.slice(-2).every((point) => point.totalMs >= 2000);
    if (
      current.totalMs >= 5000
      || (current.totalMs >= 3000 && (okHistory.length < 2 || recentTwoSlow))
      || (current.totalMs >= 800 && isDynamicSpike(latencyHistory))
    ) {
      anomalies.push({
        id: `network-${service.id}-latency`,
        ruleId: 'network-services',
        service: 'network',
        severity: current.totalMs >= 5000 ? 'critical' : 'warning',
        title: `${service.name} 响应缓慢`,
        evidence: `总耗时 ${current.totalMs.toFixed(0)}ms（DNS ${current.dnsMs.toFixed(0)}ms，HTTPS ${current.httpsMs.toFixed(0)}ms）`,
        timestamp: current.timestamp,
        entity: service.id,
      });
    }
  }
  return anomalies;
}

function detectAdGuard(source: NetDashSource<AdGuardDashboard>, now: number): NetDashAnomaly[] {
  const data = source.data;
  if (source.disabled || !source.ok || !data) return [];
  const anomalies: NetDashAnomaly[] = [];
  if (data.status && !data.status.protectionEnabled) {
    anomalies.push({
      id: 'adguard-protection-disabled',
      ruleId: 'adguard-protection',
      service: 'adguard',
      severity: 'warning',
      title: 'DNS 拦截已关闭',
      evidence: data.dnsConfig?.protectionDisabledUntil
        ? `暂停至 ${new Date(data.dnsConfig.protectionDisabledUntil).toLocaleString('zh-CN')}`
        : 'AdGuard 全局保护当前未启用',
      timestamp: now,
      entity: 'protection',
    });
  }
  if (data.filtering && (
    !data.filtering.enabled
    || (data.filtering.activeFilters === 0 && data.filtering.userRulesCount === 0)
  )) {
    anomalies.push({
      id: 'adguard-filtering-disabled',
      ruleId: 'adguard-protection',
      service: 'adguard',
      severity: 'warning',
      title: 'DNS 过滤规则未生效',
      evidence: `${data.filtering.activeFilters} 个订阅启用，${data.filtering.userRulesCount} 条用户规则`,
      timestamp: now,
      entity: 'filters',
    });
  }
  const quality = data.queryQuality;
  if (!quality || quality.total < 20) return anomalies;
  const failureRate = (quality.failures / quality.total) * 100;
  if (failureRate >= 5) {
    anomalies.push({
      id: 'adguard-dns-failures',
      ruleId: 'adguard-quality',
      service: 'adguard',
      severity: failureRate >= 15 ? 'critical' : 'warning',
      title: 'DNS 解析失败率升高',
      evidence: `最近 ${quality.total} 次查询中 ${quality.failures} 次 SERVFAIL/REFUSED（${percent(failureRate)}）`,
      timestamp: quality.windowEnd,
      entity: 'querylog',
    });
  }
  const nxdomainRate = (quality.nxdomain / quality.total) * 100;
  if (nxdomainRate >= 40 || isDynamicSpike(quality.history.nxdomain)) {
    anomalies.push({
      id: 'adguard-nxdomain-spike',
      ruleId: 'adguard-quality',
      service: 'adguard',
      severity: 'warning',
      title: 'NXDOMAIN 查询突增',
      evidence: `最近查询窗口 NXDOMAIN 占比 ${percent(nxdomainRate)}`,
      timestamp: quality.windowEnd,
      entity: 'querylog',
    });
  }
  const slowUpstream = quality.slowUpstreams.find((upstream) => upstream.count >= 3 && upstream.averageLatency >= 500);
  if (slowUpstream) {
    anomalies.push({
      id: `adguard-upstream-${slowUpstream.address}`,
      ruleId: 'adguard-quality',
      service: 'adguard',
      severity: slowUpstream.averageLatency >= 1000 ? 'critical' : 'warning',
      title: 'DNS 上游响应缓慢',
      evidence: `${slowUpstream.address} 平均 ${slowUpstream.averageLatency.toFixed(0)}ms（${slowUpstream.count} 次）`,
      timestamp: quality.windowEnd,
      entity: slowUpstream.address,
    });
  }
  const busyClient = quality.busyClients[0];
  if (busyClient && busyClient.count / quality.total >= 0.3) {
    anomalies.push({
      id: `adguard-busy-client-${busyClient.name}`,
      ruleId: 'adguard-quality',
      service: 'adguard',
      severity: 'warning',
      title: '单客户端 DNS 查询突增',
      evidence: `${busyClient.name} 占最近查询窗口 ${percent((busyClient.count / quality.total) * 100)}（${busyClient.count}/${quality.total} 次）`,
      timestamp: quality.windowEnd,
      entity: busyClient.name,
    });
  }
  return anomalies;
}

export function detectNetDashAnomalies(
  input: NetDashAnomalyInput,
  ruleSeverities?: Partial<Record<NetDashRuleId, NetDashRuleSeverity>>,
): NetDashAnomaly[] {
  const now = input.now ?? Date.now();
  const anomalies: NetDashAnomaly[] = [];
  addSourceFailure(anomalies, 'router', input.xiaomi, now);
  addSourceFailure(anomalies, 'nikki', input.nikki, now);
  addSourceFailure(anomalies, 'chinadns', input.chinadns, now);
  addSourceFailure(anomalies, 'adguard', input.adguard, now);
  addSourceFailure(anomalies, 'network', input.serviceTests, now);

  anomalies.push(...detectRouter(input.xiaomi, now));
  anomalies.push(...detectNikki(input.nikki, now));
  anomalies.push(...detectChinaDns(input.chinadns, now));
  anomalies.push(...detectAdGuard(input.adguard, now));
  anomalies.push(...detectNetworkServices(input.serviceTests));

  return anomalies.map((anomaly) => {
    const configuredSeverity = ruleSeverities?.[anomaly.ruleId];
    return configuredSeverity && configuredSeverity !== 'auto'
      ? { ...anomaly, severity: configuredSeverity }
      : anomaly;
  }).sort((left, right) => (
    SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    || right.timestamp - left.timestamp
  ));
}
