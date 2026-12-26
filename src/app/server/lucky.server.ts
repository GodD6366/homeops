import axios from 'axios';

interface LuckyConfig {
  enabled: boolean;
  baseUrl: string;
  openToken: string;
  timeout?: number;
}

interface LuckyResponse {
  success: boolean;
  message?: string;
  data?: unknown;
}

interface LuckyStatsResult {
  total_cnt: number;
  enabled_cnt: number;
  closed_cnt: number;
  ipaddr: string | null;
  expire_time: string | null;
  connections: number;
  trafficIn: string;
  trafficOut: string;
}

interface LuckyProxyRule {
  Enable?: boolean;
  [key: string]: unknown;
}

interface LuckyRuleGroup {
  ProxyList?: LuckyProxyRule[];
}

interface LuckyStatistic {
  Connections?: number;
  TrafficIn?: number;
  TrafficOut?: number;
}

interface LuckyRulesResponse {
  ret?: number;
  ruleList?: LuckyRuleGroup[];
  statistics?: Record<string, LuckyStatistic>;
}

interface LuckyDdnsResponse {
  ret?: number;
  data?: Array<{ IpAddr?: string; Ipv4Addr?: string }>;
}

interface LuckySslResponse {
  ret?: number;
  list?: Array<{ CertsInfo?: Array<{ NotAfterTime?: string }> }>;
}

interface IpdbQueryResult {
  ret: number;
  result: Array<{
    DBRemark: string;
    Result: string;
  }>;
}

interface LuckyIpdbConfig {
  enabled: boolean;
  baseUrl: string;
  openTokens: string[];
  timeout?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

export class LuckyClient {
  private enabled = false;
  private openToken: string | null = null;
  private baseUrl: string | null = null;
  private timeout = 5000;

  static init(config: LuckyConfig): LuckyClient {
    const client = new LuckyClient();
    client.enabled = config.enabled;
    client.baseUrl = config.baseUrl.replace(/\/+$/, '');
    client.openToken = config.openToken;
    client.timeout = config.timeout ?? 5000;
    return client;
  }

  getState(): boolean {
    return this.enabled;
  }

  private buildUrl(path: string, params: Record<string, string> = {}): string | null {
    if (!this.baseUrl || !this.openToken) return null;
    const url = new URL(path, `${this.baseUrl}/`);
    url.searchParams.set('_', Date.now().toString());
    url.searchParams.set('openToken', this.openToken);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
    return url.toString();
  }

  async getRules(): Promise<[LuckyProxyRule[], number, number, number]> {
    const url = this.buildUrl('/api/webservice/rules');
    if (!url) return [[], 0, 0, 0];

    let rules: LuckyProxyRule[] = [];
    let connections = 0;
    let trafficIn = 0;
    let trafficOut = 0;

    try {
      const response = await axios.get<LuckyRulesResponse>(url, { timeout: this.timeout });
      if (response.data.ret === 0) {
        for (const rule of response.data.ruleList ?? []) {
          if (rule.ProxyList) rules = [...rules, ...rule.ProxyList];
        }
        for (const statistic of Object.values(response.data.statistics ?? {})) {
          connections += statistic.Connections ?? 0;
          trafficIn += statistic.TrafficIn ?? 0;
          trafficOut += statistic.TrafficOut ?? 0;
        }
      }
    } catch (error) {
      console.error('获取 Lucky 规则列表失败:', errorMessage(error));
    }

    return [rules, connections, trafficIn, trafficOut];
  }

  async getIp(): Promise<string | null> {
    const url = this.buildUrl('/api/ddnstasklist');
    if (!url) return null;

    try {
      const response = await axios.get<LuckyDdnsResponse>(url, { timeout: this.timeout });
      const first = response.data.ret === 0 ? response.data.data?.[0] : undefined;
      return first?.IpAddr || first?.Ipv4Addr || null;
    } catch (error) {
      console.error('获取 Lucky IP 地址失败:', errorMessage(error));
      return null;
    }
  }

  async getSsl(): Promise<string | null> {
    const url = this.buildUrl('/api/ssl');
    if (!url) return null;

    try {
      const response = await axios.get<LuckySslResponse>(url, { timeout: this.timeout });
      return response.data.ret === 0
        ? response.data.list?.[0]?.CertsInfo?.[0]?.NotAfterTime ?? null
        : null;
    } catch (error) {
      console.error('获取 Lucky SSL 证书信息失败:', errorMessage(error));
      return null;
    }
  }

  async queryIpdb(ip: string): Promise<IpdbQueryResult | null> {
    const url = this.buildUrl('/api/ipdb/query', { ip });
    if (!url) return null;

    try {
      const response = await axios.get<IpdbQueryResult>(url, { timeout: this.timeout });
      return response.data.ret === 0 && response.data.result ? response.data : null;
    } catch (error) {
      console.error('查询 Lucky IP 数据库失败:', errorMessage(error));
      return null;
    }
  }

  async getLuckyStatusInfo(): Promise<LuckyResponse | LuckyStatsResult> {
    if (!this.getState()) return { success: false, message: 'Lucky 服务未启用' };

    const [rules, connections, trafficIn, trafficOut] = await this.getRules();
    const enabledCount = rules.filter((rule) => rule.Enable).length;
    const ipaddr = await this.getIp();
    const expiresAt = await this.getSsl();

    return {
      total_cnt: rules.length,
      enabled_cnt: enabledCount,
      closed_cnt: rules.length - enabledCount,
      ipaddr,
      expire_time: expiresAt?.split(' ')[0] ?? null,
      connections,
      trafficIn: StringUtils.strFilesize(trafficIn),
      trafficOut: StringUtils.strFilesize(trafficOut),
    };
  }
}

class StringUtils {
  static strFilesize(size: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let index = 0;
    let fileSize = size;

    while (fileSize >= 1024 && index < units.length - 1) {
      fileSize /= 1024;
      index++;
    }

    return `${fileSize.toFixed(2)} ${units[index]}`;
  }
}

let luckyClientInstance: LuckyClient | null = null;

export async function getLuckyStatusInfo(): Promise<LuckyResponse | LuckyStatsResult> {
  if (!luckyClientInstance) return { success: false, message: 'Lucky 客户端未初始化' };
  return luckyClientInstance.getLuckyStatusInfo();
}

export function initLuckyConfig(config: LuckyConfig): LuckyClient {
  luckyClientInstance = LuckyClient.init(config);
  return luckyClientInstance;
}

/** 全局 OpenToken 优先；IPDB 专用 Token 作为兼容回退。 */
export function resolveLuckyIpdbOpenTokens(
  ipdbOpenToken: string | undefined,
  globalOpenToken: string | undefined,
): string[] {
  return [...new Set(
    [globalOpenToken, ipdbOpenToken]
      .map((token) => token?.trim() ?? '')
      .filter(Boolean),
  )];
}

/** 使用候选 OpenToken 查询 IPDB，前一个 Token 失败时自动回退。 */
export async function queryIpdbWithFallback(
  config: LuckyIpdbConfig,
  ip: string,
): Promise<IpdbQueryResult | null> {
  for (const openToken of config.openTokens) {
    const client = LuckyClient.init({
      enabled: config.enabled,
      baseUrl: config.baseUrl,
      openToken,
      timeout: config.timeout,
    });
    const result = await client.queryIpdb(ip);
    if (result) return result;
  }
  return null;
}

export async function queryIpdbInfo(ip: string): Promise<LuckyResponse | IpdbQueryResult> {
  if (!luckyClientInstance) return { success: false, message: 'Lucky 客户端未初始化' };
  const result = await luckyClientInstance.queryIpdb(ip);
  return result ?? { success: false, message: '查询 IP 数据库失败' };
}
