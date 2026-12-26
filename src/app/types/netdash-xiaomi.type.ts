export interface WanRateSample {
  timestamp: number;
  download: number | null;
  upload: number | null;
}

export interface XiaomiRouterDashboard {
  hardware: string | null;
  firmware: string | null;
  authentication: 'SHA-256' | 'SHA-1';
  updatedAt: number;
  /** 路由器采集的 WAN 原始速率，单位 B/s。与大盘按需采集的系统指标分开。 */
  wanHistory?: WanRateSample[];
  history: Array<WanRateSample & {
    onlineDevices: number | null;
    cpuLoad: number | null;
    memoryUsage: number | null;
  }>;
  metrics: {
    connectionCount?: number | null;
    connectionLimit?: number | null;
    uptimeSeconds: number | null;
    temperature: number | null;
    cpuLoad: number | null;
    memoryUsage: number | null;
    onlineDevices: number | null;
    uploadBytesPerSecond: number | null;
    downloadBytesPerSecond: number | null;
    uploadedBytes: number | null;
    downloadedBytes: number | null;
  };
  devices: Array<{
    id: string;
    mac: string;
    name: string;
    uploadBytesPerSecond: number | null;
    downloadBytesPerSecond: number | null;
    onlineSeconds: number | null;
  }>;
}
