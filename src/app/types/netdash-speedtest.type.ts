export type SpeedtestMode = 'wan' | 'lan' | 'proxy';

export type SpeedtestTrigger = 'manual' | 'scheduled' | 'capability';

export type SpeedtestProxySource = 'cloudflare' | 'vultr' | 'cachefly';

export interface SpeedSample {
  ms: number;
  mbps: number;
}

export interface SpeedtestConfig {
  /** 是否启用定时外网宽带测速（需后台调度器运行）。 */
  scheduleEnabled: boolean;
  /** 定时测速间隔（分钟），30–10080。 */
  scheduleIntervalMinutes: number;
  /** 首选 Speedtest.net 节点 ID（纯数字，留空自动优选同运营商节点）。 */
  preferredServerId: string;
  /** 备选优先地区关键字（如 上海、北京、shanghai）。 */
  preferredRegions: string[];
  /** 下行达标线（Mbps），null 表示不判定。 */
  minDownloadMbps: number | null;
  /** 上行达标线（Mbps），null 表示不判定。 */
  minUploadMbps: number | null;
  /** 延迟告警阈值（ms），null 表示不判定。 */
  maxLatencyMs: number | null;
  /** 低于达标线或定时测速失败时是否推送 Bark 告警。 */
  alertEnabled: boolean;
  /** 告警冷却时间（分钟），5–10080。 */
  alertCooldownMinutes: number;
  /** 手动测速不达标时是否也推送告警。 */
  alertOnManual: boolean;
  /** 历史最大保留条数（20–500）。 */
  historyLimit: number;
  /** 代理测速专用 Mihomo Selector 策略组名称（可选）。 */
  proxyGroup: string;
  /** 代理测速默认下载源偏好。 */
  proxySource: SpeedtestProxySource;
  /** 代理测速并发连接数（1–8）。 */
  proxyStreams: number;
}

export interface SpeedtestThresholdBreach {
  metric: 'download' | 'upload' | 'latency';
  actual: number;
  threshold: number;
  message: string;
}

export interface SpeedtestThresholdEvaluation {
  passed: boolean;
  breaches: SpeedtestThresholdBreach[];
}

export interface SpeedtestRecord {
  id: string;
  mode: SpeedtestMode;
  trigger: SpeedtestTrigger;
  ok: boolean;
  downMbps: number | null;
  upMbps: number | null;
  latencyMs: number | null;
  jitterMs: number | null;
  downBytes?: number;
  upBytes?: number;
  server: string;
  isp?: string;
  target?: string;
  source: string;
  exitIp?: string;
  exitColo?: string;
  exitOrg?: string;
  downSamples?: SpeedSample[];
  upSamples?: SpeedSample[];
  error?: string | null;
  thresholdPassed?: boolean;
  thresholdBreaches?: string[];
  createdAt: number;
}

export interface SpeedtestRuntimeState {
  lastScheduledRunAt: number | null;
  lastScheduledStatus: 'ok' | 'error' | null;
  lastScheduledError: string | null;
  lastAlertAt: number | null;
  lastAlertSummary: string | null;
  schedulerActive: boolean;
  nextScheduledRunAt: number | null;
}

export interface SpeedtestActiveRun {
  id: string;
  mode: SpeedtestMode;
  trigger: SpeedtestTrigger;
  startedAt: number;
  target?: string;
}

export interface SpeedtestHelperStatus {
  available: boolean;
  path: string;
  upstream: string;
}

export interface SpeedtestProxyNodeOption {
  name: string;
  type: string;
  alive: boolean;
  delayMs: number | null;
  isGroup: boolean;
  now?: string;
  members?: string[];
  inSpeedGroup?: boolean;
}

export interface SpeedtestProxyContext {
  available: boolean;
  reason: string | null;
  configuredGroup: string;
  hasConfiguredGroup: boolean;
  selectorGroups: string[];
  nodes: SpeedtestProxyNodeOption[];
}

export type SpeedtestStreamEvent =
  | { phase: 'ping'; message?: string; ms?: number; resolvedNode?: string }
  | { phase: 'ping_done'; latencyMs: number; resolvedNode?: string }
  | { phase: 'retry'; message: string }
  | { phase: 'meta'; exitIp?: string; exitColo?: string; exitOrg?: string; streams?: number }
  | { phase: 'down'; ms: number; mbps: number; avgMbps?: number; streams?: number }
  | { phase: 'up'; ms: number; mbps: number }
  | { phase: 'keepalive' }
  | { phase: 'done'; record: SpeedtestRecord; thresholdPassed?: boolean; thresholdBreaches?: string[] }
  | { phase: 'error'; error: string };

export interface SpeedtestDashboardResponse {
  config: SpeedtestConfig;
  latestWan: SpeedtestRecord | null;
  latestByMode: Record<SpeedtestMode, SpeedtestRecord | null>;
  history: SpeedtestRecord[];
  runtime: SpeedtestRuntimeState;
  activeRun: SpeedtestActiveRun | null;
  helper: SpeedtestHelperStatus;
  proxy: SpeedtestProxyContext;
  canEdit: boolean;
}
