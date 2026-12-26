/**
 * NetDash V2 多主机基础设施（服务器监控 / Docker 容器管理 / 飞牛只读存储）类型定义。
 *
 * 安全约束：所有面向浏览器或 MCP 返回的类型均严格脱敏，绝不包含 SSH 私钥或 API Token 明文。
 */

export type InfraSection = 'servers' | 'docker' | 'drive';

export type InfraTransport = 'ssh' | 'local' | 'proxmox' | 'openwrt';

export type InfraHostRole = 'server' | 'nas-fnos' | 'docker' | 'hypervisor' | 'router';

export type InfraSshAuthType = 'key-inline' | 'key-file' | 'agent';

export interface InfraCapabilities {
  metrics: boolean;
  docker: boolean;
  drive: boolean;
}

/** 面向浏览器/API 的脱敏主机配置（不含私钥或 Token Secret）。 */
export interface InfraHostPublic {
  id: string;
  name: string;
  description: string;
  role: InfraHostRole;
  transport: InfraTransport;
  enabled: boolean;
  /** 关联首页服务目录中的所属主机标签（如 飞牛NAS / 192.0.2.18 / PVE 192.0.2.17）。 */
  serviceHostTag: string;
  capabilities: InfraCapabilities;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  sshAuthType: InfraSshAuthType;
  sshKeyPath: string;
  hasInlineKey: boolean;
  hasKnownHostKey: boolean;
  hostKeyFingerprint: string;
  sudoDocker: boolean;
  sudoSmart: boolean;
  apiUrl: string;
  useEnvProxmox: boolean;
  proxmoxGuestId?: number;
  proxmoxTokenId: string;
  hasProxmoxTokenSecret: boolean;
  tlsInsecure: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 一键接入只返回公钥安装命令和待核对的服务端指纹。 */
export interface InfraSshEnrollment {
  id: string;
  command: string;
  fingerprint: string;
  expiresAt: number;
}

/** 新增/更新主机时的表单输入（敏感字段仅写入，永不回传）。 */
export interface InfraHostInput {
  id?: string;
  name: string;
  description?: string;
  role: InfraHostRole;
  transport: InfraTransport;
  enabled?: boolean;
  serviceHostTag?: string;
  capabilities: InfraCapabilities;
  sshHost?: string;
  sshPort?: number;
  sshUser?: string;
  sshAuthType?: InfraSshAuthType;
  sshKeyPath?: string;
  /** 仅写入：留空在编辑时保持原私钥不变。 */
  sshPrivateKey?: string;
  clearSshPrivateKey?: boolean;
  /** OpenSSH 公钥/known_hosts 行（可多行，用于 StrictHostKeyChecking=yes 固定校验）。 */
  knownHostKey?: string;
  clearKnownHostKey?: boolean;
  sudoDocker?: boolean;
  sudoSmart?: boolean;
  apiUrl?: string;
  useEnvProxmox?: boolean;
  proxmoxGuestId?: number;
  proxmoxTokenId?: string;
  /** 仅写入：留空在编辑时保持原 Secret 不变。 */
  proxmoxTokenSecret?: string;
  clearProxmoxTokenSecret?: boolean;
  tlsInsecure?: boolean;
}

/** 从现有服务目录/环境变量推导的主机接入建议（不伪造遥测数据）。 */
export interface InfraHostSuggestion {
  id: string;
  name: string;
  serviceHostTag: string;
  suggestedHost: string;
  role: InfraHostRole;
  transport: InfraTransport;
  capabilities: InfraCapabilities;
  serviceCount: number;
  alreadyConfigured: boolean;
  hint: string;
}

export interface ScannedHostKeyItem {
  keyType: string;
  publicKey: string;
  fingerprint: string;
  knownHostLine: string;
}

export interface HostKeyScanResult {
  host: string;
  port: number;
  keys: ScannedHostKeyItem[];
  combinedKnownHosts: string;
  primaryFingerprint: string;
  scannedAt: number;
}

export interface HostConnectionTestResult {
  ok: boolean;
  transport: InfraTransport;
  latencyMs: number;
  hostname: string | null;
  os: string | null;
  dockerAvailable: boolean | null;
  isFnOs: boolean | null;
  message: string;
  testedAt: number;
}

/* ---------- 服务器监控 ---------- */

export interface HostTemperatureSensor {
  label: string;
  sensor: string;
  tempC: number;
  highC: number | null;
}

export interface HostFilesystemUsage {
  mount: string;
  device: string;
  fsType: string;
  totalBytes: number;
  usedBytes: number;
  availBytes: number;
  usedPct: number;
}

export interface HostNetworkInterfaceRate {
  name: string;
  rxBytesPerSec: number;
  txBytesPerSec: number;
}

export interface HostMetricsSnapshot {
  hostId: string;
  hostName: string;
  role: InfraHostRole;
  transport: InfraTransport;
  serviceHostTag: string;
  capabilities: InfraCapabilities;
  online: boolean;
  sampledAt: number;
  latencyMs: number | null;
  error: string | null;
  system: {
    hostname: string;
    os: string;
    kernel: string;
    arch: string;
    uptimeSec: number | null;
    cpuModel: string;
  } | null;
  cpu: {
    usagePct: number | null;
    cores: number | null;
    load1: number | null;
    load5: number | null;
    load15: number | null;
  };
  memory: {
    totalBytes: number | null;
    usedBytes: number | null;
    availableBytes: number | null;
    usedPct: number | null;
    swapTotalBytes: number | null;
    swapUsedBytes: number | null;
  };
  temperatures: HostTemperatureSensor[];
  maxTempC: number | null;
  filesystems: HostFilesystemUsage[];
  diskIo?: { readBytesPerSec: number; writeBytesPerSec: number };
  network: {
    rxBytesPerSec: number | null;
    txBytesPerSec: number | null;
    interfaces: HostNetworkInterfaceRate[];
  };
  proxmox?: {
    nodesOnline: number;
    nodesTotal: number;
    vmsRunning: number;
    vmsTotal: number;
    lxcRunning: number;
    lxcTotal: number;
  };
}

export interface InfraServersOverview {
  hosts: HostMetricsSnapshot[];
  configuredCount: number;
  enabledCount: number;
  onlineCount: number;
  sampledAt: number;
}

/* ---------- Docker 容器管理 ---------- */

export type DockerActionType = 'start' | 'stop' | 'restart';

export interface DockerPortBinding {
  hostIp: string;
  hostPort: string;
  containerPort: string;
  protocol: string;
  raw: string;
}

export interface DockerMountInfo {
  type: string;
  source: string;
  destination: string;
  mode: string;
  rw: boolean;
}

export interface DockerContainerSummary {
  id: string;
  shortId: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health: 'healthy' | 'unhealthy' | 'starting' | 'none';
  createdAt: string;
  runningFor: string;
  command: string;
  ports: DockerPortBinding[];
  mountsSummary: string[];
  networks: string[];
  composeProject: string | null;
  composeService: string | null;
  cpuPct: number | null;
  memUsedBytes: number | null;
  memLimitBytes: number | null;
  memPct: number | null;
  netRxBytes: number | null;
  netTxBytes: number | null;
  blockReadBytes: number | null;
  blockWriteBytes: number | null;
  pids: number | null;
}

export interface DockerImageSummary {
  id: string;
  shortId: string;
  repository: string;
  tag: string;
  sizeBytes: number | null;
  sizeText: string;
  createdAt: string;
  inUseCount: number;
}

export interface DockerEngineInfo {
  version: string;
  os: string;
  arch: string;
  totalContainers: number;
  running: number;
  paused: number;
  stopped: number;
  imagesCount: number;
  memoryTotalBytes: number | null;
  cpus: number | null;
}

export interface DockerHostSnapshot {
  hostId: string;
  hostName: string;
  role: InfraHostRole;
  transport: InfraTransport;
  online: boolean;
  sampledAt: number;
  latencyMs: number | null;
  error: string | null;
  engine: DockerEngineInfo | null;
  containers: DockerContainerSummary[];
  images: DockerImageSummary[];
}

export interface DockerOverviewResponse {
  hosts: DockerHostSnapshot[];
  sampledAt: number;
}

/** 单个容器的受控详情（严格不含 Config.Env 环境变量，避免密钥泄露）。 */
export interface DockerContainerDetail {
  hostId: string;
  hostName: string;
  id: string;
  shortId: string;
  name: string;
  image: string;
  imageId: string;
  state: string;
  status: string;
  health: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  restartPolicy: string;
  restartCount: number;
  networkMode: string;
  ipAddresses: Array<{ network: string; ip: string; gateway: string }>;
  ports: DockerPortBinding[];
  mounts: DockerMountInfo[];
  cmd: string[];
  entrypoint: string[];
  workingDir: string;
  /** 仅返回环境变量数量，永不输出键值对。 */
  envCount: number;
  labels: Record<string, string>;
  sampledAt: number;
}

export interface DockerContainerLogs {
  hostId: string;
  hostName: string;
  containerId: string;
  containerName: string;
  tail: number;
  since: string | null;
  truncated: boolean;
  lines: string[];
  sampledAt: number;
}

export interface DockerActionResult {
  hostId: string;
  hostName: string;
  containerId: string;
  containerName: string;
  action: DockerActionType;
  ok: boolean;
  message: string;
  completedAt: number;
}

/* ---------- 飞牛 / NAS 只读存储监测 ---------- */

export interface StoragePoolInfo {
  id: string;
  name: string;
  kind: 'fnos-vol' | 'mdraid' | 'zfs' | 'btrfs' | 'lvm' | 'proxmox' | 'mount';
  mountPoint: string;
  device: string;
  fsType: string;
  raidLevel: string | null;
  status: 'healthy' | 'degraded' | 'rebuilding' | 'unknown';
  statusText: string;
  totalBytes: number;
  usedBytes: number;
  availBytes: number;
  usedPct: number;
  members: string[];
  syncProgressPct: number | null;
}

export interface StorageDiskHealth {
  status: 'healthy' | 'warning' | 'critical' | 'unknown';
  smartSupported: boolean;
  smartPassed: boolean | null;
  smartSource: 'smartctl' | 'sysfs' | 'none';
  tempC: number | null;
  powerOnHours: number | null;
  powerCycles: number | null;
  wearPct: number | null;
  reallocatedSectors: number | null;
  pendingSectors: number | null;
  uncorrectableErrors: number | null;
  summary: string;
}

export interface StorageDiskPartition {
  name: string;
  sizeBytes: number;
  fsType: string;
  mountPoint: string;
}

export interface StorageDiskInfo {
  name: string;
  path: string;
  model: string;
  vendor: string;
  serial: string;
  transport: string;
  mediaType: 'NVMe' | 'SSD' | 'HDD' | 'Unknown';
  sizeBytes: number;
  state: string;
  readBytesPerSec: number | null;
  writeBytesPerSec: number | null;
  readIops: number | null;
  writeIops: number | null;
  ioUtilPct: number | null;
  health: StorageDiskHealth;
  partitions: StorageDiskPartition[];
}

export interface DriveHostSnapshot {
  hostId: string;
  hostName: string;
  role: InfraHostRole;
  transport: InfraTransport;
  online: boolean;
  sampledAt: number;
  latencyMs: number | null;
  error: string | null;
  isFnOs: boolean;
  osLabel: string;
  readOnlyEnforced: true;
  summary: {
    poolCount: number;
    diskCount: number;
    totalBytes: number;
    usedBytes: number;
    availBytes: number;
    usedPct: number;
    totalReadBytesPerSec: number;
    totalWriteBytesPerSec: number;
    maxTempC: number | null;
    unhealthyDisks: number;
    degradedPools: number;
  };
  pools: StoragePoolInfo[];
  disks: StorageDiskInfo[];
  notes: string[];
}

export interface DriveOverviewResponse {
  hosts: DriveHostSnapshot[];
  sampledAt: number;
}
