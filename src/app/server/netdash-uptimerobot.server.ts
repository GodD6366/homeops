export type UptimeRobotMonitorStatus = 'up' | 'down' | 'paused' | 'unknown';

export interface UptimeRobotMonitor {
  id: number;
  name: string;
  url: string | null;
  status: UptimeRobotMonitorStatus;
  uptimeRatio: number | null;
}

export interface UptimeRobotSnapshot {
  source: 'api-v2' | 'public-status-page';
  monitors: UptimeRobotMonitor[];
  fetchedAt: number;
  warning: string | null;
}

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

interface UptimeRobotClientOptions {
  apiKey?: string;
  statusPageUrl?: string;
  timeoutMs?: number;
  fetcher?: FetchLike;
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function mapApiStatus(value: unknown): UptimeRobotMonitorStatus {
  const status = Number(value);
  if (status === 2) return 'up';
  if (status === 8 || status === 9) return 'down';
  if (status === 0) return 'paused';
  return 'unknown';
}

function mapPublicStatus(value: unknown): UptimeRobotMonitorStatus {
  const status = String(value ?? '').trim().toLowerCase();
  if (['success', 'up', 'operational'].includes(status)) return 'up';
  if (['danger', 'error', 'down', 'failed'].includes(status)) return 'down';
  if (status === 'paused') return 'paused';
  return 'unknown';
}

function mapUptimeRatio(value: unknown): number | null {
  const first = String(value ?? '').split('-')[0].split(',')[0].trim();
  const ratio = Number(first);
  return Number.isFinite(ratio) && ratio >= 0 && ratio <= 100 ? ratio : null;
}

function publicStatusEndpoint(statusPageUrl: string): string {
  const url = new URL(statusPageUrl);
  const slug = url.pathname.split('/').filter(Boolean).at(-1);
  if (!slug || !/^[A-Za-z0-9_-]+$/.test(slug)) {
    throw new Error('UptimeRobot 状态页地址无效');
  }
  return new URL(`/api/getMonitorList/${slug}`, url.origin).toString();
}

async function readJson(response: Response, source: string): Promise<unknown> {
  if (!response.ok) throw new Error(`${source} 返回 HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new Error(`${source} 返回了无效 JSON`);
  }
}

export class UptimeRobotClient {
  private readonly apiKey: string;
  private readonly statusPageUrl: string;
  private readonly timeoutMs: number;
  private readonly fetcher: FetchLike;

  constructor(options: UptimeRobotClientOptions) {
    this.apiKey = options.apiKey?.trim() ?? '';
    this.statusPageUrl = options.statusPageUrl?.trim() ?? '';
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.fetcher = options.fetcher ?? fetch;
  }

  private async fetchFromApi(): Promise<UptimeRobotMonitor[]> {
    const body = new URLSearchParams({
      api_key: this.apiKey,
      format: 'json',
      logs: '0',
      custom_uptime_ratios: '30',
    });
    const response = await this.fetcher('https://api.uptimerobot.com/v2/getMonitors', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      cache: 'no-store',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const root = toRecord(await readJson(response, 'UptimeRobot API'));
    if (root.stat !== 'ok' || !Array.isArray(root.monitors)) {
      throw new Error('UptimeRobot API 返回失败状态');
    }
    return root.monitors.map((value) => {
      const monitor = toRecord(value);
      return {
        id: Number(monitor.id) || 0,
        name: String(monitor.friendly_name ?? monitor.name ?? ''),
        url: typeof monitor.url === 'string' ? monitor.url : null,
        status: mapApiStatus(monitor.status),
        uptimeRatio: mapUptimeRatio(monitor.custom_uptime_ratio),
      };
    }).filter((monitor) => monitor.id > 0);
  }

  private async fetchFromPublicStatusPage(): Promise<UptimeRobotMonitor[]> {
    const response = await this.fetcher(publicStatusEndpoint(this.statusPageUrl), {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const root = toRecord(await readJson(response, 'UptimeRobot 公开状态页'));
    if (root.status !== 'ok' || !Array.isArray(root.data)) {
      throw new Error('UptimeRobot 公开状态页返回失败状态');
    }
    return root.data.map((value) => {
      const monitor = toRecord(value);
      const ratio = toRecord(monitor['30dRatio']);
      return {
        id: Number(monitor.monitorId) || 0,
        name: String(monitor.name ?? ''),
        url: typeof monitor.url === 'string' ? monitor.url : null,
        status: mapPublicStatus(monitor.statusClass),
        uptimeRatio: mapUptimeRatio(ratio.ratio),
      };
    }).filter((monitor) => monitor.id > 0);
  }

  async getSnapshot(now = Date.now()): Promise<UptimeRobotSnapshot> {
    let apiWarning: string | null = null;
    if (this.apiKey) {
      try {
        return {
          source: 'api-v2',
          monitors: await this.fetchFromApi(),
          fetchedAt: now,
          warning: null,
        };
      } catch (error) {
        apiWarning = error instanceof Error ? error.message : 'UptimeRobot API 请求失败';
      }
    }
    if (!this.statusPageUrl) {
      throw new Error(apiWarning ?? '未配置 UptimeRobot API Key 或公开状态页');
    }
    return {
      source: 'public-status-page',
      monitors: await this.fetchFromPublicStatusPage(),
      fetchedAt: now,
      warning: apiWarning,
    };
  }
}
