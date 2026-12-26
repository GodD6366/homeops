import { tr } from "../../i18n/index.ts";
import { fmtBytes, isValidNum } from "../../lib/format";

/**
 * NetDash V2 飞牛 / Linux / Proxmox 只读存储监测类型与同源数据适配器。
 * 类型定义同步自 HomeOps 主仓库 `src/app/types/netdash-infra.type.ts`（仅只读展示所需字段，绝不包含任何凭据）。
 */

export type InfraHostRole = "server" | "nas-fnos" | "docker" | "hypervisor" | "router";

export type InfraTransport = "ssh" | "local" | "proxmox" | "openwrt";

export interface StoragePoolInfo {
  id: string;
  name: string;
  kind: "fnos-vol" | "mdraid" | "zfs" | "btrfs" | "lvm" | "proxmox" | "mount";
  mountPoint: string;
  device: string;
  fsType: string;
  raidLevel: string | null;
  status: "healthy" | "degraded" | "rebuilding" | "unknown";
  statusText: string;
  totalBytes: number;
  usedBytes: number;
  availBytes: number;
  usedPct: number;
  members: string[];
  syncProgressPct: number | null;
}

export interface StorageDiskHealth {
  status: "healthy" | "warning" | "critical" | "unknown";
  smartSupported: boolean;
  smartPassed: boolean | null;
  smartSource: "smartctl" | "sysfs" | "none";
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
  mediaType: "NVMe" | "SSD" | "HDD" | "Unknown";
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

export type ToneLevel = "ok" | "warn" | "bad" | "muted" | "blue";

export const SERVERS_CONFIG_HREF = "/admin/netdash/v2/servers";

interface ApiEnvelope<T> {
  success?: boolean;
  data?: T & { message?: string };
  error?: { message?: string } | string;
  message?: string;
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/**
 * 同源调用 `/api/netdash/infra/drive` 获取多主机只读存储快照。
 * 绝不跨域、绝不伪造数据，清晰区分断网、鉴权失效、服务端错误与格式异常。
 */
export async function fetchInfraDriveOverview(options?: {
  hostId?: string;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<DriveOverviewResponse> {
  const params = new URLSearchParams();
  if (options?.hostId && options.hostId !== "all") {
    params.set("hostId", options.hostId);
  }
  if (options?.forceRefresh) {
    params.set("refresh", "1");
  }
  const qs = params.toString();
  const url = `/api/netdash/infra/drive${qs ? `?${qs}` : ""}`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal: options?.signal,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new Error(tr("网络已断开，无法连接只读存储监测接口"), { cause: err });
    }
    throw new Error(tr("无法连接到 NetDash 存储接口，请检查网络后重试"), { cause: err });
  }

  let payload: ApiEnvelope<DriveOverviewResponse> | null;
  try {
    payload = (await response.json()) as ApiEnvelope<DriveOverviewResponse>;
  } catch {
    payload = null;
  }

  if (!response.ok || payload?.success === false) {
    const errMsg =
      (typeof payload?.error === "string" ? payload.error : payload?.error?.message) ||
      payload?.data?.message ||
      payload?.message;
    if (errMsg) throw new Error(errMsg);
    if (response.status === 401 || response.status === 403) {
      throw new Error(tr("登录态已失效或缺少存储读取权限（netdash:read）"));
    }
    if (response.status === 501) {
      throw new Error(tr("当前环境尚未接通 /api/netdash/infra/drive 接口"));
    }
    throw new Error(tr("读取只读存储监测数据失败（HTTP {0}）", response.status));
  }

  const data = payload?.data;
  if (!data || !Array.isArray(data.hosts)) {
    throw new Error(tr("存储监测接口返回格式异常，请稍后重试"));
  }
  return data;
}

export function buildDiskKey(hostId: string, diskPath: string): string {
  return `${hostId}:${diskPath}`;
}

export function isDiskStandby(disk: StorageDiskInfo): boolean {
  const st = disk.state.trim().toLowerCase();
  return st === "standby" || st === "sleep" || st === "sleeping" || st === "suspended";
}

export function formatBytesPerSec(bytesPerSec: number | null | undefined): string {
  if (!isValidNum(bytesPerSec) || bytesPerSec < 0) return "—";
  return `${fmtBytes(bytesPerSec)}/s`;
}

export function bytesPerSecToMBs(bytesPerSec: number | null | undefined): number | undefined {
  if (!isValidNum(bytesPerSec) || bytesPerSec < 0) return undefined;
  return bytesPerSec / (1024 * 1024);
}

export function formatPowerOnHours(hours: number | null | undefined): string {
  if (!isValidNum(hours) || hours < 0) return "—";
  const rounded = Math.round(hours);
  const days = Math.floor(rounded / 24);
  if (days >= 1) {
    return tr("{0} 小时（约 {1} 天）", rounded.toLocaleString("zh-CN"), days.toLocaleString("zh-CN"));
  }
  return tr("{0} 小时", rounded.toLocaleString("zh-CN"));
}

export function formatPowerOnCompact(hours: number | null | undefined): string {
  if (!isValidNum(hours) || hours < 0) return "—";
  const rounded = Math.round(hours);
  const days = Math.floor(rounded / 24);
  if (days >= 1) return `${rounded.toLocaleString("zh-CN")}h (${days}d)`;
  return `${rounded.toLocaleString("zh-CN")}h`;
}

export function diskTempTone(tempC: number | null | undefined): "ok" | "warn" | "bad" | "muted" {
  if (!isValidNum(tempC) || tempC <= 0) return "muted";
  if (tempC >= 60) return "bad";
  if (tempC >= 50) return "warn";
  return "ok";
}

export function poolStatusMeta(status: StoragePoolInfo["status"]): { label: string; tone: ToneLevel } {
  switch (status) {
    case "healthy":
      return { label: tr("健康"), tone: "ok" };
    case "degraded":
      return { label: tr("降级告警"), tone: "bad" };
    case "rebuilding":
      return { label: tr("同步/重建中"), tone: "warn" };
    default:
      return { label: tr("状态未知"), tone: "muted" };
  }
}

export function diskHealthMeta(status: StorageDiskHealth["status"]): { label: string; tone: ToneLevel } {
  switch (status) {
    case "healthy":
      return { label: tr("健康"), tone: "ok" };
    case "warning":
      return { label: tr("告警"), tone: "warn" };
    case "critical":
      return { label: tr("严重异常"), tone: "bad" };
    default:
      return { label: tr("未知"), tone: "muted" };
  }
}

export function poolKindLabel(kind: StoragePoolInfo["kind"]): string {
  switch (kind) {
    case "fnos-vol":
      return tr("飞牛存储空间");
    case "mdraid":
      return "MD RAID";
    case "zfs":
      return "ZFS";
    case "btrfs":
      return "Btrfs";
    case "lvm":
      return "LVM";
    case "proxmox":
      return "Proxmox";
    default:
      return tr("挂载卷");
  }
}

export function hostRoleLabel(role: InfraHostRole): string {
  switch (role) {
    case "nas-fnos":
      return tr("飞牛 NAS");
    case "hypervisor":
      return "PVE";
    case "docker":
      return "Docker";
    case "router":
      return tr("路由网关");
    default:
      return tr("服务器");
  }
}

export function transportLabel(transport: InfraTransport): string {
  switch (transport) {
    case "ssh":
      return "SSH";
    case "local":
      return tr("本机");
    case "proxmox":
      return "PVE API";
    case "openwrt":
      return "OpenWrt";
  }
}

export function toneTextClass(tone: ToneLevel): string {
  switch (tone) {
    case "ok":
      return "text-[var(--u5-ok)]";
    case "warn":
      return "text-[var(--u5-warn)]";
    case "bad":
      return "text-[var(--u5-bad)]";
    case "blue":
      return "text-[var(--u5-blue)]";
    default:
      return "text-[var(--u5-ink-3)]";
  }
}

export function tonePillClass(tone: ToneLevel): string {
  switch (tone) {
    case "ok":
      return "bg-[var(--u5-ok-soft)] text-[var(--u5-ok)]";
    case "warn":
      return "bg-[var(--u5-warn-soft)] text-[var(--u5-warn)]";
    case "bad":
      return "bg-[var(--u5-bad-soft)] text-[var(--u5-bad)]";
    case "blue":
      return "bg-[var(--u5-blue-soft)] text-[var(--u5-blue)]";
    default:
      return "bg-[var(--u5-subtle)] text-[var(--u5-ink-3)]";
  }
}

export function readInitialHostParam(): string {
  if (typeof window === "undefined") return "all";
  try {
    const parentHost = new URLSearchParams(window.parent.location.search).get("host")?.trim();
    if (parentHost) return parentHost;
  } catch {
    // 非同源父窗口时回退读取当前窗口参数
  }
  const ownHost = new URLSearchParams(window.location.search).get("host")?.trim();
  return ownHost || "all";
}
