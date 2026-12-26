import type {
  Dhcpv6Mode,
  FirewallTarget,
  GatewayMutationResult,
  GatewayOverviewResponse,
  GatewayProbeResult,
  SnapshotDomain,
  WanProto,
} from "./gatewayTypes";

/**
 * OpenWrt 统一网关配置同源数据适配器（仅调用同源 `/api/netdash/gateway`，禁止跨域与 `/api/v1`）。
 */

const GATEWAY_ENDPOINT = "/api/netdash/gateway";

interface ApiEnvelope<T> {
  success?: boolean;
  error?: string;
  message?: string;
  data?: T & { message?: string; code?: string };
}

export const DOMAIN_LABELS: Record<SnapshotDomain, string> = {
  wan: "WAN 接入",
  lan: "LAN 内网",
  dhcp: "DHCP 池",
  leases: "静态租约",
  forwards: "端口转发",
  firewall: "防火墙规则",
};

export const PROTO_LABELS: Record<WanProto, string> = {
  dhcp: "DHCP 自动获取",
  pppoe: "PPPoE 宽带拨号",
  static: "静态 IP",
};

export const DHCPV6_LABELS: Record<Dhcpv6Mode, string> = {
  server: "服务器",
  relay: "中继",
  hybrid: "混合",
  disabled: "停用",
};

export const TARGET_LABELS: Record<FirewallTarget, string> = {
  ACCEPT: "允许 (ACCEPT)",
  REJECT: "拒绝 (REJECT)",
  DROP: "丢弃 (DROP)",
};

export const ROLLBACK_TIMEOUT_OPTIONS = [30, 60, 90, 120, 180] as const;

function extractErrorMessage<T>(status: number, payload: ApiEnvelope<T>, fallback: string): string {
  if (payload.data && typeof payload.data === "object" && typeof payload.data.message === "string" && payload.data.message) {
    return payload.data.message;
  }
  if (typeof payload.message === "string" && payload.message) return payload.message;
  if (typeof payload.error === "string" && payload.error) return payload.error;
  if (status === 401) return "请先使用管理员账号登录";
  if (status === 403) return "权限不足，仅管理员可操作网关配置";
  return `${fallback} (HTTP ${status})`;
}

export async function fetchGatewayOverview(wan?: string, signal?: AbortSignal): Promise<GatewayOverviewResponse> {
  const path = wan ? `${GATEWAY_ENDPOINT}?wan=${encodeURIComponent(wan)}` : GATEWAY_ENDPOINT;
  const response = await fetch(path, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<GatewayOverviewResponse>;
  if (!response.ok || !payload.success || !payload.data) {
    throw new Error(extractErrorMessage(response.status, payload, "读取 OpenWrt 网关配置失败"));
  }
  return payload.data;
}

export async function fetchGatewayProbe(signal?: AbortSignal): Promise<GatewayProbeResult> {
  const timeoutSignal = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(6000) : undefined;
  const combined =
    signal && timeoutSignal && "any" in AbortSignal ? AbortSignal.any([signal, timeoutSignal]) : (signal ?? timeoutSignal);
  const response = await fetch(`${GATEWAY_ENDPOINT}?probe=1`, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal: combined,
  });
  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<GatewayProbeResult>;
  if (!response.ok || !payload.success || !payload.data) {
    throw new Error(extractErrorMessage(response.status, payload, "OpenWrt 连通性探测失败"));
  }
  return payload.data;
}

export async function postGatewayAction<T = GatewayMutationResult>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch(GATEWAY_ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (!response.ok || !payload.success || !payload.data) {
    throw new Error(extractErrorMessage(response.status, payload, "执行 OpenWrt 网关操作失败"));
  }
  return payload.data;
}

export function formatUptimeZh(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0 || days > 0) parts.push(`${hours} 小时`);
  parts.push(`${mins} 分钟`);
  return parts.join(" ");
}

export function formatBytesZh(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${Math.round(bytes / 1024)} KiB`;
}

export function formatTimeZh(timestamp: number): string {
  return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
}

export function parseListInput(text: string): string[] {
  return text
    .split(/[\s,，;；\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseLinesInput(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseOptionalInt(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : Number.NaN;
}

export function computePoolRangeText(lanIp: string, netmask: string, start: number, limit: number): string {
  const parseIp = (ip: string): number | null => {
    const parts = ip.trim().split(".");
    if (parts.length !== 4) return null;
    const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : Number.NaN));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    return (((nums[0] << 24) >>> 0) + (nums[1] << 16) + (nums[2] << 8) + nums[3]) >>> 0;
  };
  const toIp = (n: number): string => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  const ipNum = parseIp(lanIp);
  const maskNum = parseIp(netmask);
  if (ipNum === null || maskNum === null || !Number.isInteger(start) || !Number.isInteger(limit) || start < 1 || limit < 1) {
    return "无法计算范围";
  }
  const network = (ipNum & maskNum) >>> 0;
  const broadcast = (network | (~maskNum >>> 0)) >>> 0;
  const first = network + start;
  const last = first + limit - 1;
  if (first >= broadcast || last >= broadcast) {
    return "地址池超出当前 LAN 子网范围，请调小起始偏移或数量";
  }
  return `${toIp(first)} – ${toIp(last)}（共 ${limit} 个地址）`;
}
