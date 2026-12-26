import { inferDeviceKind } from "../../engine/normalize/clientsAndPorts";
import type { ClientDevice } from "../../types/network";

export type FirewallRuleType = "forwarding" | "rule" | "redirect";

export interface FirewallZone {
  name: string;
  networks: string;
  input: string;
  output: string;
  forward: string;
}

export interface FirewallRule {
  id: string;
  type: FirewallRuleType;
  name: string;
  src: string;
  dest: string;
  action: string;
  enabled: boolean;
  conditions: string[];
}

export interface FirewallSnapshot {
  zones: FirewallZone[];
  rules: FirewallRule[];
  forward: string;
  sampledAt: number;
}

export type LimitFieldKey = "upload" | "download" | "connections" | "newPerSecond";

export type DeviceLimitValues = Record<LimitFieldKey, number>;

export interface LimitFieldSpec {
  readonly key: LimitFieldKey;
  readonly label: string;
  readonly short: string;
  readonly unit: string;
  readonly max: number;
  readonly stops: readonly number[];
  readonly presets: readonly number[];
}

export const LIMIT_FIELDS: readonly LimitFieldSpec[] = [
  {
    key: "upload",
    label: "上传限速",
    short: "上传",
    unit: " Mbps",
    max: 1000,
    stops: [0, 2, 5, 10, 20, 50, 100, 200, 500, 1000],
    presets: [0, 5, 20, 50, 100],
  },
  {
    key: "download",
    label: "下载限速",
    short: "下载",
    unit: " Mbps",
    max: 1000,
    stops: [0, 5, 10, 20, 50, 100, 200, 300, 500, 1000],
    presets: [0, 10, 50, 100, 300],
  },
  {
    key: "connections",
    label: "并发连接数",
    short: "并发连接",
    unit: "",
    max: 65535,
    stops: [0, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 65535],
    presets: [0, 200, 500, 1000, 5000],
  },
  {
    key: "newPerSecond",
    label: "每秒新建连接",
    short: "每秒新建",
    unit: "/s",
    max: 10000,
    stops: [0, 10, 20, 50, 100, 200, 500, 1000, 5000, 10000],
    presets: [0, 20, 50, 100, 500],
  },
] as const;

export const UNLIMITED_VALUES: DeviceLimitValues = {
  upload: 0,
  download: 0,
  connections: 0,
  newPerSecond: 0,
};

export interface DeviceLimitRecord extends DeviceLimitValues {
  policyVersion: 1;
  mac: string;
  name: string;
  ip?: string;
  /** 兼容上游 ClientsV5 等可能读取的字段 */
  upMbps: number;
  downMbps: number;
  enabled: boolean;
}

export interface DeviceLimitsResponse {
  policyVersion: 1;
  armed: boolean;
  checkedAt: number;
  policies: Record<string, DeviceLimitValues>;
  devices: DeviceLimitRecord[];
  error?: string;
}

const MAC_PATTERN = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;

export function normalizeMac(raw: string): string {
  return raw.trim().toUpperCase().replaceAll("-", ":");
}

export function isValidMac(raw: string): boolean {
  return MAC_PATTERN.test(normalizeMac(raw));
}

export function hasAnyLimit(values: DeviceLimitValues): boolean {
  return values.upload > 0 || values.download > 0 || values.connections > 0 || values.newPerSecond > 0;
}

export function limitsEqual(a: DeviceLimitValues, b: DeviceLimitValues): boolean {
  return (
    a.upload === b.upload &&
    a.download === b.download &&
    a.connections === b.connections &&
    a.newPerSecond === b.newPerSecond
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNonNegInt(value: unknown, max: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(max, Math.round(num));
}

function extractApiError(payload: unknown, fallback: string): string {
  if (!isRecord(payload)) return fallback;
  if (typeof payload.error === "string" && payload.error.trim()) return payload.error.trim();
  if (isRecord(payload.error) && typeof payload.error.message === "string" && payload.error.message.trim()) {
    return payload.error.message.trim();
  }
  if (isRecord(payload.data) && typeof payload.data.message === "string" && payload.data.message.trim()) {
    return payload.data.message.trim();
  }
  if (typeof payload.message === "string" && payload.message.trim()) return payload.message.trim();
  return fallback;
}

function buildDeviceRecord(mac: string, values: DeviceLimitValues, name = "", ip?: string): DeviceLimitRecord {
  const normalized = normalizeMac(mac);
  return {
    policyVersion: 1,
    mac: normalized,
    name,
    ip,
    upload: values.upload,
    download: values.download,
    connections: values.connections,
    newPerSecond: values.newPerSecond,
    upMbps: values.upload,
    downMbps: values.download,
    enabled: hasAnyLimit(values),
  };
}

function parsePoliciesMap(raw: unknown): Record<string, DeviceLimitValues> {
  if (!isRecord(raw)) throw new Error("路由器设备限制数据格式错误");
  const next: Record<string, DeviceLimitValues> = {};
  for (const [rawMac, value] of Object.entries(raw)) {
    const mac = normalizeMac(rawMac);
    if (!MAC_PATTERN.test(mac) || !isRecord(value)) continue;
    const item: DeviceLimitValues = {
      upload: asNonNegInt(value.upload, 1000),
      download: asNonNegInt(value.download, 1000),
      connections: asNonNegInt(value.connections, 65535),
      newPerSecond: asNonNegInt(value.newPerSecond, 10000),
    };
    if (hasAnyLimit(item)) {
      next[mac] = item;
    }
  }
  return next;
}

function toLimitsResponse(policies: Record<string, DeviceLimitValues>): DeviceLimitsResponse {
  const devices = Object.entries(policies).map(([mac, values]) => buildDeviceRecord(mac, values));
  return {
    policyVersion: 1,
    armed: true,
    checkedAt: Math.floor(Date.now() / 1000),
    policies,
    devices,
  };
}

export async function fetchNetDashFirewall(
  signal?: AbortSignal,
): Promise<{ ok: true; data: FirewallSnapshot } | { ok: false; error: string; status?: number }> {
  try {
    const response = await fetch("/api/netdash/firewall", {
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(payload) || payload.success !== true || !isRecord(payload.data)) {
      const fallback =
        response.status === 401
          ? "请先登录管理员账号"
          : response.status === 403
            ? "当前会话无权读取防火墙配置"
            : `无法读取防火墙配置（HTTP ${response.status}）`;
      return { ok: false, error: extractApiError(payload, fallback), status: response.status };
    }
    const data = payload.data;
    const rawZones = Array.isArray(data.zones) ? data.zones : [];
    const zones: FirewallZone[] = rawZones
      .filter(isRecord)
      .map((row) => ({
        name: asString(row.name),
        networks: asString(row.networks),
        input: asString(row.input).toUpperCase(),
        output: asString(row.output).toUpperCase(),
        forward: asString(row.forward).toUpperCase(),
      }))
      .filter((z) => z.name.length > 0);

    const rawRules = Array.isArray(data.rules) ? data.rules : [];
    const rules: FirewallRule[] = rawRules
      .filter(isRecord)
      .flatMap((row, idx): FirewallRule[] => {
        const type = row.type;
        if (type !== "forwarding" && type !== "rule" && type !== "redirect") return [];
        const conditions = Array.isArray(row.conditions)
          ? row.conditions.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          : [];
        const name =
          asString(row.name) ||
          (type === "forwarding" ? "区域转发" : type === "redirect" ? "端口映射" : "访问规则");
        const src = asString(row.src);
        const dest = asString(row.dest);
        const action = asString(row.action).toUpperCase();
        return [
          {
            id: `${type}-${idx}-${src || "gw"}-${dest || "gw"}-${name}`,
            type,
            name,
            src,
            dest,
            action,
            enabled: row.enabled !== false,
            conditions,
          },
        ];
      });

    return {
      ok: true,
      data: {
        zones,
        rules,
        forward: asString(data.forward).toUpperCase(),
        sampledAt: typeof data.sampledAt === "number" && Number.isFinite(data.sampledAt) ? data.sampledAt : Date.now(),
      },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, error: "" };
    }
    return { ok: false, error: "无法连接防火墙接口，请检查网络与服务状态" };
  }
}

export async function fetchNetDashDeviceLimits(
  signal?: AbortSignal,
): Promise<{ ok: true; data: DeviceLimitsResponse } | { ok: false; error: string; status?: number }> {
  try {
    const response = await fetch("/api/netdash/device-limits", {
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(payload) || !isRecord(payload.policies)) {
      const fallback =
        response.status === 401
          ? "请先登录管理员账号"
          : response.status === 403
            ? "仅管理员可管理设备限速"
            : `无法读取设备管控配置（HTTP ${response.status}）`;
      return { ok: false, error: extractApiError(payload, fallback), status: response.status };
    }
    const policies = parsePoliciesMap(payload.policies);
    return { ok: true, data: toLimitsResponse(policies) };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      return { ok: false, error: "" };
    }
    return { ok: false, error: "无法连接设备管控接口，请检查网络与 OpenWrt 服务" };
  }
}

export async function saveNetDashDeviceLimit(
  rawMac: string,
  values: DeviceLimitValues,
): Promise<
  | { ok: true; data: DeviceLimitsResponse; verified: boolean; message: string }
  | { ok: false; error: string; status?: number }
> {
  const mac = normalizeMac(rawMac);
  if (!MAC_PATTERN.test(mac)) {
    return { ok: false, error: "MAC 地址格式无效，需为冒号分隔的 6 组十六进制" };
  }
  for (const field of LIMIT_FIELDS) {
    const v = values[field.key];
    if (!Number.isInteger(v) || v < 0 || v > field.max) {
      return { ok: false, error: `${field.label}必须为 0 到 ${field.max} 之间的整数` };
    }
  }
  try {
    const response = await fetch("/api/netdash/device-limits", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mac,
        upload: values.upload,
        download: values.download,
        connections: values.connections,
        newPerSecond: values.newPerSecond,
      }),
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(payload) || !isRecord(payload.policies)) {
      const fallback =
        response.status === 401
          ? "登录已失效，请重新登录"
          : response.status === 403
            ? "仅管理员或同源页面可修改设备限制"
            : `保存设备限制失败（HTTP ${response.status}）`;
      return { ok: false, error: extractApiError(payload, fallback), status: response.status };
    }
    const policies = parsePoliciesMap(payload.policies);
    const readback = policies[mac] ?? UNLIMITED_VALUES;
    const verified = limitsEqual(readback, values);
    const clearing = !hasAnyLimit(values);
    const message = verified
      ? clearing
        ? "已清空该设备直连 WAN 限制并回读确认"
        : "已写入 OpenWrt 并回读确认生效配置"
      : "路由器已响应，但回读配置与提交值存在差异，请核对当前数值";
    return {
      ok: true,
      data: toLimitsResponse(policies),
      verified,
      message,
    };
  } catch {
    return { ok: false, error: "保存失败：网络中断或 OpenWrt 无响应，请刷新核对当前配置" };
  }
}

/** 可选从 /api/netdash 补充离线或 Nikki 设备名单，失败时静默降级不阻断页面。 */
export async function fetchNetDashDevicesSupplement(signal?: AbortSignal): Promise<ClientDevice[]> {
  try {
    const response = await fetch("/api/netdash", {
      cache: "no-store",
      credentials: "same-origin",
      signal,
    });
    if (!response.ok) return [];
    const payload: unknown = await response.json().catch(() => null);
    if (!isRecord(payload) || payload.success !== true || !isRecord(payload.data)) return [];
    const data = payload.data;
    const byMac = new Map<string, ClientDevice>();

    const ingest = (list: unknown, defaultOnline: boolean) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!isRecord(item)) continue;
        const mac = normalizeMac(asString(item.mac));
        if (!MAC_PATTERN.test(mac)) continue;
        const name = asString(item.name) || mac;
        const ip = asString(item.ip) || asString(item.ipAddress);
        const online = typeof item.online === "boolean" ? item.online : defaultOnline;
        const prev = byMac.get(mac);
        if (prev) {
          const betterName = prev.name === mac && name !== mac ? name : prev.name;
          byMac.set(mac, {
            ...prev,
            name: betterName,
            ip: prev.ip && prev.ip !== "—" ? prev.ip : ip || "—",
            online: prev.online || online,
          });
          continue;
        }
        byMac.set(mac, {
          id: `netdash-${mac}`,
          name,
          hostname: "",
          model: "",
          mac,
          ip: ip || "—",
          fixedIp: false,
          localDns: "",
          zone: "internal",
          kind: inferDeviceKind(name, "", mac, ip),
          online,
          historyRx: [],
          policy: "rule",
          topApps: [],
          blockedAdsToday: 0,
        });
      }
    };

    if (isRecord(data.nikki) && isRecord(data.nikki.data)) {
      ingest(data.nikki.data.devices, false);
    }
    if (isRecord(data.xiaomi) && isRecord(data.xiaomi.data)) {
      ingest(data.xiaomi.data.devices, true);
    }
    if (Array.isArray(data.recentDevices)) {
      ingest(data.recentDevices, true);
    }

    return [...byMac.values()];
  } catch {
    return [];
  }
}
