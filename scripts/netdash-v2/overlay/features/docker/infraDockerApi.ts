import { tr } from "../../i18n/index.ts";
import { fetchInfraOverview } from "../../infra-overview";

/**
 * HomeOps `/api/netdash/infra/*` 同源 Docker 数据适配器（严格禁止跨域与 /api/v1 代理）。
 * 类型与主仓库 `src/app/types/netdash-infra.type.ts` 保持只读对齐，绝不输出敏感凭据或环境变量。
 */

export type DockerActionType = "start" | "stop" | "restart";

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
  health: "healthy" | "unhealthy" | "starting" | "none";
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
  role: string;
  transport: string;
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

export interface DockerContainerDetailData {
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
  envCount: number;
  labels: Record<string, string>;
  sampledAt: number;
}

export interface DockerContainerLogsData {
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

interface InfraHostsApiResponse {
  hosts?: Array<{
    id: string;
    name: string;
    enabled: boolean;
    capabilities?: { docker?: boolean };
  }>;
  canOperateDocker?: boolean;
}

export interface InfraDockerHostsMeta {
  canOperateDocker: boolean;
  totalHosts: number;
  dockerEnabledHosts: number;
}

export interface InfraDockerContainerItem {
  /** 跨主机唯一键：`${hostId}:${container.id}` */
  key: string;
  hostId: string;
  hostName: string;
  hostOnline: boolean;
  engineVersion: string;
  normalizedStatus: "running" | "restarting" | "stopped";
  memMb: number | null;
  memLimitMb: number | null;
  portsText: string;
  networkText: string;
  container: DockerContainerSummary;
}

export interface InfraDockerImageItem {
  key: string;
  hostId: string;
  hostName: string;
  image: DockerImageSummary;
}

export function normalizeContainerStatus(state: string): "running" | "restarting" | "stopped" {
  const lower = state.toLowerCase();
  if (lower === "running") return "running";
  if (lower === "restarting") return "restarting";
  return "stopped";
}

export function formatBytes(bytes: number | null | undefined, digits = 1): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const abs = Math.abs(bytes);
  const idx = Math.min(units.length - 1, Math.floor(Math.log(abs) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 100 || idx === 0 ? value.toFixed(0) : value.toFixed(digits)} ${units[idx]}`;
}

export function formatPortsCompact(ports: DockerPortBinding[]): string {
  if (!ports.length) return "";
  return ports
    .map((port) =>
      port.hostPort
        ? `${port.hostPort}->${port.containerPort}/${port.protocol}`
        : `${port.containerPort}/${port.protocol}`,
    )
    .join(", ");
}

export function toContainerItem(host: DockerHostSnapshot, container: DockerContainerSummary): InfraDockerContainerItem {
  return {
    key: `${host.hostId}:${container.id}`,
    hostId: host.hostId,
    hostName: host.hostName,
    hostOnline: host.online,
    engineVersion: host.engine?.version ?? "",
    normalizedStatus: normalizeContainerStatus(container.state),
    memMb: container.memUsedBytes !== null ? container.memUsedBytes / (1024 * 1024) : null,
    memLimitMb: container.memLimitBytes !== null ? container.memLimitBytes / (1024 * 1024) : null,
    portsText: formatPortsCompact(container.ports),
    networkText: container.networks.join(", "),
    container,
  };
}

/** 仅允许同源相对路径 `/api/netdash/...`，统一解析 SUCCESS/ERROR 与 apiError 格式。 */
async function requestSameOriginNetdash<T>(path: string, init?: RequestInit): Promise<T> {
  if (!path.startsWith("/api/netdash/")) {
    throw new Error(tr("拒绝访问非同源受控接口"));
  }
  let response: Response;
  try {
    response = await fetch(path, {
      cache: "no-store",
      credentials: "same-origin",
      ...init,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new Error(tr("网络连接失败，请检查服务是否在线"));
  }

  let body: {
    success?: boolean;
    data?: T & { message?: string };
    error?: { message?: string } | string;
  } = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }

  if (response.status === 401) {
    throw new Error(tr("登录会话已过期，请刷新页面重新登录"));
  }
  if (response.status === 403) {
    const serverMsg = typeof body.error === "object" ? body.error?.message : body.data?.message;
    throw new Error(serverMsg || tr("权限不足，当前账号无权访问此操作"));
  }
  if (!response.ok || body.success === false) {
    const serverMsg =
      (typeof body.error === "object" ? body.error?.message : typeof body.error === "string" ? body.error : undefined) ||
      body.data?.message ||
      tr("接口请求失败 ({0})", response.status);
    throw new Error(serverMsg);
  }
  if (body.data === undefined) {
    throw new Error(tr("后端返回数据格式异常"));
  }
  return body.data;
}

export async function fetchDockerHostsMeta(signal?: AbortSignal): Promise<InfraDockerHostsMeta> {
  const data = await requestSameOriginNetdash<InfraHostsApiResponse>("/api/netdash/infra/hosts", { signal });
  const hosts = Array.isArray(data.hosts) ? data.hosts : [];
  return {
    canOperateDocker: Boolean(data.canOperateDocker),
    totalHosts: hosts.length,
    dockerEnabledHosts: hosts.filter((h) => h.enabled && h.capabilities?.docker).length,
  };
}

export async function fetchDockerOverview(options: {
  hostId?: string;
  refresh?: boolean;
  signal: AbortSignal;
  onPreview: (overview: DockerOverviewResponse & { total: number }) => void;
}): Promise<DockerOverviewResponse> {
  const params = new URLSearchParams();
  if (options?.hostId && options.hostId !== "all") params.set("hostId", options.hostId);
  if (options?.refresh) params.set("refresh", "1");
  const qs = params.toString();
  return fetchInfraOverview<DockerHostSnapshot, DockerOverviewResponse>(
    qs ? `/api/netdash/infra/docker?${qs}` : "/api/netdash/infra/docker",
    options.signal, options.onPreview,
  );
}

export async function fetchDockerInspect(
  hostId: string,
  containerId: string,
  signal?: AbortSignal,
): Promise<DockerContainerDetailData> {
  const params = new URLSearchParams({
    detail: "inspect",
    hostId,
    containerId,
  });
  return requestSameOriginNetdash<DockerContainerDetailData>(`/api/netdash/infra/docker?${params.toString()}`, {
    signal,
  });
}

export async function fetchDockerLogs(
  hostId: string,
  containerId: string,
  options?: { tail?: number; since?: string; signal?: AbortSignal },
): Promise<DockerContainerLogsData> {
  const params = new URLSearchParams({
    detail: "logs",
    hostId,
    containerId,
    tail: String(options?.tail ?? 100),
  });
  if (options?.since) params.set("since", options.since);
  return requestSameOriginNetdash<DockerContainerLogsData>(`/api/netdash/infra/docker?${params.toString()}`, {
    signal: options?.signal,
  });
}

export async function postDockerAction(params: {
  hostId: string;
  containerId: string;
  containerName: string;
  action: DockerActionType;
  reason?: string;
}): Promise<DockerActionResult> {
  return requestSameOriginNetdash<DockerActionResult>("/api/netdash/infra/docker", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      hostId: params.hostId,
      containerId: params.containerId,
      containerName: params.containerName,
      action: params.action,
      reason: params.reason?.trim() || undefined,
      confirm: "CONFIRM",
    }),
  });
}

/** 读取同源父窗口或当前窗口的 `?host=` 查询参数，用于从主机页跳转到特定 Docker 主机。 */
export function readInitialHostParam(): string {
  const candidates: string[] = [window.location.search];
  try {
    if (window.parent && window.parent !== window && window.parent.location.origin === window.location.origin) {
      candidates.unshift(window.parent.location.search);
    }
  } catch {
    // 忽略跨源访问异常
  }
  for (const search of candidates) {
    const host = new URLSearchParams(search).get("host")?.trim();
    if (host) return host;
  }
  return "all";
}
