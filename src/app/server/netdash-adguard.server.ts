import http from 'node:http';
import https from 'node:https';
import axios, { AxiosInstance } from 'axios';

import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoAdGuardHttp } from '@/app/server/demo-adguard.server';
import { getResolvedAppSetting } from '@/app/server/app-config.server';

const adguardHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 8 });
const adguardHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 8, rejectUnauthorized: false });
const clientCache = new Map<string, AdGuardClient>();

// AdGuard Home 配置选项
export interface AdGuardConfig {
  baseUrl: string;
  username: string;
  password: string;
  timeout?: number;
}

// AdGuard Home 状态
export interface AdGuardStatus {
  version: string;
  running: boolean;
  protectionEnabled: boolean;
  dnsPort: number;
  dnsAddresses: string[];
}

// 排行条目（域名/客户端/上游服务器通用）
export interface AdGuardRankItem {
  name: string;
  count: number;
}

// 上游服务器（含平均响应时间）
export interface AdGuardUpstream {
  addr: string;
  count: number;
  avgMs: number;
}

export interface AdGuardHistory {
  timeUnit: string;
  queries: number[];
  blocked: number[];
  blockRate: number[];
}

export interface AdGuardQualityHistory {
  timestamps: number[];
  queries: number[];
  failures: number[];
  nxdomain: number[];
  cacheHitRate: number[];
  averageLatency: number[];
}

export interface AdGuardQueryQuality {
  total: number;
  failures: number;
  nxdomain: number;
  cacheHitRate: number;
  averageLatency: number;
  windowStart: number;
  windowEnd: number;
  history: AdGuardQualityHistory;
  slowUpstreams: Array<{ address: string; count: number; averageLatency: number; failures: number }>;
  busyClients: Array<{ name: string; count: number }>;
}

export interface AdGuardDnsConfig {
  protectionDisabledUntil: string | null;
  upstreamTimeout: number;
  cacheEnabled: boolean;
  dnssecEnabled: boolean;
}

export interface AdGuardFilteringStatus {
  enabled: boolean;
  activeFilters: number;
  rulesCount: number;
  userRulesCount: number;
}

// AdGuard Home 统计
export interface AdGuardStats {
  numDnsQueries: number;
  numBlockedFiltering: number;
  blockRate: number;          // 拦截率 0-100
  avgProcessingMs: number;    // 平均处理时间（毫秒）
  topQueriedDomains: AdGuardRankItem[];
  filteredQueriedDomainsCount?: number;
  queriedDomainsSource?: 'stats' | 'querylog';
  topBlockedDomains: AdGuardRankItem[];
  topClients: AdGuardRankItem[];
  topUpstreams: AdGuardUpstream[];
  history: AdGuardHistory;
}

// AdGuard 综合数据
export interface AdGuardDashboard {
  status: AdGuardStatus | null;
  stats: AdGuardStats | null;
  queryQuality: AdGuardQueryQuality | null;
  dnsConfig: AdGuardDnsConfig | null;
  filtering: AdGuardFilteringStatus | null;
}

const ADGUARD_TRACE_CLOCK_SKEW_MS = 5_000;
const ADGUARD_TRACE_BURST_MS = 1_000;

/**
 * 筛选本次链路追踪对应的 AdGuard Home 查询日志。
 * 允许 HomeOps 主机与 OpenWrt 路由器之间存在数秒时钟偏差，并只取窗口内最新一波查询避免混入上一次旧记录。
 */
export function selectTraceEvidenceRows(
  entries: AdGuardRawQuery[],
  domain: string,
  resolver: string,
  since: number,
  until: number,
  expectedAddresses?: string[],
): AdGuardRawQuery[] {
  const minTime = since - ADGUARD_TRACE_CLOCK_SKEW_MS;
  const maxTime = until + ADGUARD_TRACE_CLOCK_SKEW_MS;
  const matched: Array<{ row: AdGuardRawQuery; time: number }> = [];
  for (const row of entries) {
    const time = Date.parse(row.time ?? '');
    if (
      row.client !== resolver
      || row.question?.name?.toLowerCase().replace(/\.$/, '') !== domain
      || !Number.isFinite(time)
      || time < minTime
      || time > maxTime
    ) {
      continue;
    }
    if (expectedAddresses?.length) {
      // 路由器的 DNS 重定向可能绕开 ADG，补查必须核对同一次 A 记录应答。
      const matchesExpected = row.question?.type === 'A' && expectedAddresses.every(ip =>
        row.answer?.some(record => record.type === 'A' && record.value === ip),
      );
      if (!matchesExpected) continue;
    }
    matched.push({ row, time });
  }
  if (matched.length <= 1) return matched.map(item => item.row);
  const latestTime = matched.reduce((max, item) => (item.time > max ? item.time : max), matched[0].time);
  return matched
    .filter(item => latestTime - item.time <= ADGUARD_TRACE_BURST_MS)
    .map(item => item.row);
}

export interface AdGuardRawQuery {
  answer?: Array<{ type?: string; value?: string }>;
  cached?: boolean;
  client?: string;
  elapsedMs?: string;
  question?: {
    name?: string;
    type?: string;
  };
  status?: string;
  time?: string;
  upstream?: string;
}

interface AdGuardQueryLogResult {
  quality: AdGuardQueryQuality;
  topQueriedDomains: AdGuardRankItem[];
  topUpstreams: AdGuardUpstream[];
}

// AdGuard stats 接口的排行字段格式为 [{ "key": number }, ...]
function parseRankList(list: unknown, limit = 10): AdGuardRankItem[] {
  if (!Array.isArray(list)) return [];
  const items: AdGuardRankItem[] = [];
  for (const item of list.slice(0, limit)) {
    if (!item || typeof item !== 'object') continue;
    const [name, count] = Object.entries(item as Record<string, number>)[0] ?? ['', 0];
    const trimmed = name.trim();
    if (!trimmed) continue;
    items.push({ name: trimmed, count: Number(count) || 0 });
  }
  return items;
}

// 从环境变量读取域名过滤列表（ADGUARD_DOMAIN_FILTER，逗号分隔，支持通配符）
function getDomainFilter(): string[] {
  return (process.env.ADGUARD_DOMAIN_FILTER ?? '')
    .split(/[,，;\n]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

// 单条过滤规则匹配：
//   *.apple.com → apple.com 及其所有子域
//   api.*.com   → 通用通配（* 匹配任意字符）
//   mi.com      → 精确或子域后缀（兼容不带通配符的写法）
export function matchDomainPattern(domain: string, pattern: string): boolean {
  const d = domain.toLowerCase();
  const p = pattern.trim().toLowerCase();
  if (!p) return false;

  if (p.startsWith('*.')) {
    const base = p.slice(2);
    return d === base || d.endsWith('.' + base);
  }

  if (p.includes('*')) {
    const regex = new RegExp(
      '^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
    );
    return regex.test(d);
  }

  return d === p || d.endsWith('.' + p);
}

// 域名是否命中任一过滤规则
export function isDomainFiltered(domain: string, filters: string[]): boolean {
  return filters.some((f) => matchDomainPattern(domain, f));
}

// AdGuard Home 客户端
export class AdGuardClient {
  private http: AxiosInstance;

  constructor(config: AdGuardConfig) {
    if (isDemoHome()) {
      this.http = demoAdGuardHttp();
      return;
    }
    const auth = Buffer.from(`${config.username}:${config.password}`).toString('base64');
    this.http = axios.create({
      baseURL: config.baseUrl.replace(/\/+$/, ''),
      timeout: config.timeout || 5000,
      httpAgent: adguardHttpAgent,
      httpsAgent: adguardHttpsAgent,
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
    });
  }

  /**
   * 获取服务状态
   */
  async getStatus(): Promise<AdGuardStatus | null> {
    try {
      const res = await this.http.get('/control/status');
      const d = res.data;
      return {
        version: d.version ?? 'N/A',
        running: d.running ?? false,
        protectionEnabled: d.protection_enabled ?? false,
        dnsPort: d.dns_port ?? 0,
        dnsAddresses: d.dns_addresses ?? [],
      };
    } catch {
      return null;
    }
  }

  /**
   * 获取统计数据（单接口包含查询数/拦截数/域名排行/上游排行）
   */
  async getStats(): Promise<AdGuardStats | null> {
    try {
      const res = await this.http.get('/control/stats');
      const s = res.data;

      const numDnsQueries = s.num_dns_queries ?? 0;
      const numBlockedFiltering = s.num_blocked_filtering ?? 0;
      const queryHistory = Array.isArray(s.dns_queries)
        ? s.dns_queries.map((value: unknown) => Number(value) || 0)
        : [];
      const blockedHistory = Array.isArray(s.blocked_filtering)
        ? s.blocked_filtering.map((value: unknown) => Number(value) || 0)
        : [];
      const historyLength = Math.max(queryHistory.length, blockedHistory.length);
      const blockRateHistory = Array.from({ length: historyLength }, (_, index) => {
        const queries = queryHistory[index] ?? 0;
        return queries > 0 ? ((blockedHistory[index] ?? 0) / queries) * 100 : 0;
      });

      // 上游服务器：合并响应次数与平均耗时
      const upstreamCount = parseRankList(s.top_upstreams_responses, 10);
      const upstreamTime = new Map<string, number>();
      if (Array.isArray(s.top_upstreams_avg_time)) {
        for (const item of s.top_upstreams_avg_time) {
          const [addr, sec] = Object.entries(item as Record<string, number>)[0] ?? ['', 0];
          upstreamTime.set(addr, Number(sec) || 0);
        }
      }
      const topUpstreams: AdGuardUpstream[] = upstreamCount.map((u) => ({
        addr: u.name,
        count: u.count,
        avgMs: (upstreamTime.get(u.name) ?? 0) * 1000,
      }));

      // 域名排行：多取后按环境变量过滤，给前端点选过滤留出余量
      const filters = getDomainFilter();
      const rawQueriedDomains = parseRankList(s.top_queried_domains, 50);
      const filteredQueriedDomains = rawQueriedDomains.filter((d) => !isDomainFiltered(d.name, filters));
      const topQueriedDomains = filteredQueriedDomains.slice(0, 15);
      const filteredQueriedDomainsCount = rawQueriedDomains.length - filteredQueriedDomains.length;

      return {
        numDnsQueries,
        numBlockedFiltering,
        blockRate: numDnsQueries > 0 ? (numBlockedFiltering / numDnsQueries) * 100 : 0,
        avgProcessingMs: (s.avg_processing_time ?? 0) * 1000,
        topQueriedDomains,
        filteredQueriedDomainsCount,
        queriedDomainsSource: 'stats',
        topBlockedDomains: parseRankList(s.top_blocked_domains, 10),
        topClients: parseRankList(s.top_clients, 10),
        topUpstreams,
        history: {
          timeUnit: typeof s.time_units === 'string' ? s.time_units : '',
          queries: queryHistory,
          blocked: blockedHistory,
          blockRate: blockRateHistory,
        },
      };
    } catch {
      return null;
    }
  }

  private async fetchQueryLogSummary(): Promise<AdGuardQueryLogResult | null> {
    try {
      const response = await this.http.get<{ data?: AdGuardRawQuery[] }>('/control/querylog', {
        params: { limit: 500 },
      });
      const queries = (response.data?.data ?? [])
        .map((item) => ({
          cached: item.cached === true,
          client: item.client ?? '未知客户端',
          domain: typeof item.question?.name === 'string' ? item.question.name.trim().replace(/\.$/, '') : '',
          elapsedMs: Number(item.elapsedMs) || 0,
          status: item.status ?? 'UNKNOWN',
          timestamp: Date.parse(item.time ?? ''),
          upstream: item.upstream ?? '',
        }))
        .filter((item) => Number.isFinite(item.timestamp))
        .sort((left, right) => left.timestamp - right.timestamp);
      if (queries.length === 0) return null;

      const windowStart = queries[0].timestamp;
      const windowEnd = queries[queries.length - 1].timestamp;
      const bucketCount = Math.min(24, Math.max(12, Math.ceil(queries.length / 20)));
      const bucketSpan = Math.max((windowEnd - windowStart) / bucketCount, 1000);
      const buckets = Array.from({ length: bucketCount }, (_, index) => ({
        timestamp: Math.round(windowStart + index * bucketSpan),
        queries: 0,
        failures: 0,
        nxdomain: 0,
        cached: 0,
        elapsedTotal: 0,
      }));
      const upstreamMap = new Map<string, { count: number; elapsedTotal: number; failures: number }>();
      const clientMap = new Map<string, number>();
      const domainMap = new Map<string, number>();

      for (const query of queries) {
        const bucketIndex = Math.min(Math.floor((query.timestamp - windowStart) / bucketSpan), bucketCount - 1);
        const bucket = buckets[Math.max(bucketIndex, 0)];
        bucket.queries += 1;
        bucket.failures += query.status === 'SERVFAIL' || query.status === 'REFUSED' ? 1 : 0;
        bucket.nxdomain += query.status === 'NXDOMAIN' ? 1 : 0;
        bucket.cached += query.cached ? 1 : 0;
        bucket.elapsedTotal += query.elapsedMs;
        clientMap.set(query.client, (clientMap.get(query.client) ?? 0) + 1);
        if (query.domain) {
          domainMap.set(query.domain, (domainMap.get(query.domain) ?? 0) + 1);
        }
        if (query.upstream && !query.cached) {
          const upstream = upstreamMap.get(query.upstream) ?? { count: 0, elapsedTotal: 0, failures: 0 };
          upstream.count += 1;
          upstream.elapsedTotal += query.elapsedMs;
          if (query.status === 'SERVFAIL' || query.status === 'REFUSED') upstream.failures += 1;
          upstreamMap.set(query.upstream, upstream);
        }
      }

      const failures = queries.filter((item) => item.status === 'SERVFAIL' || item.status === 'REFUSED').length;
      const cached = queries.filter((item) => item.cached).length;
      const quality: AdGuardQueryQuality = {
        total: queries.length,
        failures,
        nxdomain: queries.filter((item) => item.status === 'NXDOMAIN').length,
        cacheHitRate: (cached / queries.length) * 100,
        averageLatency: queries.reduce((sum, item) => sum + item.elapsedMs, 0) / queries.length,
        windowStart,
        windowEnd,
        history: {
          timestamps: buckets.map((item) => item.timestamp),
          queries: buckets.map((item) => item.queries),
          failures: buckets.map((item) => item.failures),
          nxdomain: buckets.map((item) => item.nxdomain),
          cacheHitRate: buckets.map((item) => item.queries > 0 ? (item.cached / item.queries) * 100 : 0),
          averageLatency: buckets.map((item) => item.queries > 0 ? item.elapsedTotal / item.queries : 0),
        },
        slowUpstreams: [...upstreamMap.entries()]
          .map(([address, value]) => ({
            address,
            count: value.count,
            averageLatency: value.elapsedTotal / value.count,
            failures: value.failures,
          }))
          .sort((left, right) => right.averageLatency - left.averageLatency)
          .slice(0, 5),
        busyClients: [...clientMap.entries()]
          .map(([name, count]) => ({ name, count }))
          .sort((left, right) => right.count - left.count)
          .slice(0, 5),
      };
      const topQueriedDomains: AdGuardRankItem[] = [...domainMap.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((left, right) => right.count - left.count)
        .slice(0, 50);
      const topUpstreams: AdGuardUpstream[] = [...upstreamMap.entries()]
        .map(([addr, value]) => ({
          addr,
          count: value.count,
          avgMs: value.count > 0 ? value.elapsedTotal / value.count : 0,
        }))
        .sort((left, right) => right.count - left.count)
        .slice(0, 10);

      return { quality, topQueriedDomains, topUpstreams };
    } catch {
      return null;
    }
  }

  async getQueryQuality(): Promise<AdGuardQueryQuality | null> {
    const summary = await this.fetchQueryLogSummary();
    return summary?.quality ?? null;
  }

  /** 设备视角与 DNS 服务卡共用近期日志。缓存也可能带有原上游，只认明确转发的地址，不透出上游 URL。 */
  async recentQueries() {
    const { data } = await this.http.get<{ data?: AdGuardRawQuery[] }>('/control/querylog', { params: { limit: 300 } });
    if (!Array.isArray(data.data)) throw new Error('查询日志不可用');
    return data.data.flatMap(row => {
      const domain = row.question?.name?.toLowerCase().replace(/\.$/, '');
      const time = Date.parse(row.time ?? '');
      if (!domain || !row.client || !Number.isFinite(time)) return [];
      const elapsed = Number(row.elapsedMs);
      const forwardedTo = row.cached === false && row.upstream && /^(?:\d{1,3}\.){3}\d{1,3}:\d+$/.test(row.upstream)
        ? row.upstream : null;
      return [{
        domain, time, client: row.client, status: row.status ?? '', cached: row.cached === true, forwardedTo,
        elapsedMs: row.elapsedMs != null && row.elapsedMs !== '' && Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null,
      }];
    });
  }

  /** 仅返回当前路由器在本次查询窗口内的同域名证据，不向页面暴露其他客户端或上游 URL。 */
  async getTraceEvidence(
    domain: string, resolver: string, since: number, until: number, upstream?: string, expectedAddresses?: string[],
  ) {
    const [status, config, log] = await Promise.all([
      this.getStatus(),
      this.http.get<{ upstream_dns?: string[] }>('/control/dns_info').catch(() => null),
      this.http.get<{ data?: AdGuardRawQuery[] }>('/control/querylog', {
        // 按域名搜索冷门站点时 ADG 可能扫描全部历史，仅读取最近一页并在下方精确匹配。
        params: { limit: 200 },
      }).catch(() => null),
    ]);
    if (!status?.running || status.dnsPort !== 53 || !status.dnsAddresses.includes(resolver)) return null;
    const rows = selectTraceEvidenceRows(
      log?.data.data ?? [],
      domain,
      resolver,
      since,
      until,
      expectedAddresses,
    );
    return {
      address: `${resolver}:53`,
      observed: rows.length > 0,
      cached: rows.length > 0 && rows.every(row => row.cached === true),
      defaultToNg: !!upstream && !!config?.data.upstream_dns?.includes(upstream),
      forwardedToNg: !!upstream && rows.some(row => row.cached === false && row.upstream === upstream),
    };
  }

  /** 清空 AdGuard Home DNS 缓存，使变更后的 ChinaDNS-NG 分流规则立即对入口解析生效。 */
  async clearCache(): Promise<boolean> {
    try {
      await this.http.post('/control/cache_clear');
      return true;
    } catch {
      return false;
    }
  }

  async getDnsConfig(): Promise<AdGuardDnsConfig | null> {
    try {
      const response = await this.http.get('/control/dns_info');
      const data = response.data ?? {};
      return {
        protectionDisabledUntil: typeof data.protection_disabled_until === 'string'
          ? data.protection_disabled_until
          : null,
        upstreamTimeout: Number(data.upstream_timeout) || 0,
        cacheEnabled: data.cache_enabled === true,
        dnssecEnabled: data.dnssec_enabled === true,
      };
    } catch {
      return null;
    }
  }

  async getFilteringStatus(): Promise<AdGuardFilteringStatus | null> {
    try {
      const response = await this.http.get('/control/filtering/status');
      const data = response.data ?? {};
      const filters = Array.isArray(data.filters) ? data.filters as Array<Record<string, unknown>> : [];
      return {
        enabled: data.enabled === true,
        activeFilters: filters.filter((item) => item.enabled === true).length,
        rulesCount: filters
          .filter((item) => item.enabled === true)
          .reduce((sum, item) => sum + (Number(item.rules_count) || 0), 0),
        userRulesCount: Array.isArray(data.user_rules) ? data.user_rules.length : 0,
      };
    } catch {
      return null;
    }
  }

  async setProtection(enabled: boolean, duration?: number): Promise<void> {
    await this.http.post('/control/protection', {
      enabled,
      ...(enabled || duration == null ? {} : { duration }),
    });
  }

  /**
   * 获取综合面板数据
   */
  async getDashboard(): Promise<AdGuardDashboard> {
    const [status, stats, queryLogSummary, dnsConfig, filtering] = await Promise.allSettled([
      this.getStatus(),
      this.getStats(),
      this.fetchQueryLogSummary(),
      this.getDnsConfig(),
      this.getFilteringStatus(),
    ]);
    const resolvedStats = stats.status === 'fulfilled' ? stats.value : null;
    const resolvedLog = queryLogSummary.status === 'fulfilled' ? queryLogSummary.value : null;

    let mergedStats = resolvedStats;
    if (resolvedStats && resolvedLog) {
      const nextStats: AdGuardStats = { ...resolvedStats };
      // 若 /control/stats 自身未返回域名排行（非被服务端规则过滤），回退至已拉取的 500 条查询日志聚合
      if (
        nextStats.topQueriedDomains.length === 0
        && (nextStats.filteredQueriedDomainsCount ?? 0) === 0
        && resolvedLog.topQueriedDomains.length > 0
      ) {
        const filters = getDomainFilter();
        const filtered = resolvedLog.topQueriedDomains.filter((d) => !isDomainFiltered(d.name, filters));
        nextStats.topQueriedDomains = filtered.slice(0, 15);
        nextStats.filteredQueriedDomainsCount = resolvedLog.topQueriedDomains.length - filtered.length;
        nextStats.queriedDomainsSource = 'querylog';
      }
      if (nextStats.topUpstreams.length === 0 && resolvedLog.topUpstreams.length > 0) {
        nextStats.topUpstreams = resolvedLog.topUpstreams;
      }
      mergedStats = nextStats;
    }

    return {
      status: status.status === 'fulfilled' ? status.value : null,
      stats: mergedStats,
      queryQuality: resolvedLog?.quality ?? null,
      dnsConfig: dnsConfig.status === 'fulfilled' ? dnsConfig.value : null,
      filtering: filtering.status === 'fulfilled' ? filtering.value : null,
    };
  }
}

function getCachedClient(config: AdGuardConfig): AdGuardClient {
  const key = `${config.baseUrl}\u0000${config.username}\u0000${config.password}\u0000${config.timeout ?? 5000}`;
  const cached = clientCache.get(key);
  if (cached) return cached;
  if (clientCache.size > 4) clientCache.clear();
  const client = new AdGuardClient(config);
  clientCache.set(key, client);
  return client;
}

export function hasAdGuardEnvConfig(): boolean {
  return Boolean(process.env.ADGUARD_URL && process.env.ADGUARD_USERNAME && process.env.ADGUARD_PASSWORD);
}

// 从环境变量创建客户端（复用 Keep-Alive 连接池）
export function createAdGuardClientFromEnv(): AdGuardClient {
  if (isDemoHome()) return new AdGuardClient({ baseUrl: '', username: '', password: '' });
  const baseUrl = process.env.ADGUARD_URL;
  const username = process.env.ADGUARD_USERNAME;
  const password = process.env.ADGUARD_PASSWORD;

  if (!baseUrl || !username || !password) {
    throw new Error('缺少 AdGuard Home 环境变量：ADGUARD_URL / ADGUARD_USERNAME / ADGUARD_PASSWORD');
  }

  return getCachedClient({ baseUrl, username, password });
}

/** 链路追踪使用保存的管理配置，不依赖大盘是否已初始化环境变量。 */
export async function getConfiguredAdGuardClient() {
  if (isDemoHome()) return createAdGuardClientFromEnv();
  const [baseUrl, username, password] = await Promise.all(
    ['ADGUARD_URL', 'ADGUARD_USERNAME', 'ADGUARD_PASSWORD'].map(key => getResolvedAppSetting(key)),
  );
  if (typeof baseUrl !== 'string' || !baseUrl || typeof username !== 'string' || !username
    || typeof password !== 'string' || !password) return null;
  return getCachedClient({ baseUrl, username, password, timeout: 1800 });
}
