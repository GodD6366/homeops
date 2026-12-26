import { tr } from "../../i18n/index.ts";
import type { LiveSpeedHistoryItem, SpeedSample } from "../../engine/liveAdapter";
import type { ProxyGroup } from "../../types/network";
import { buildProxyNodeTree, type ProxyNodeTreeGroup } from "./SpeedNodeSelector";

/** 只读接口同步自主仓库 src/app/types/netdash-speedtest.type.ts */
export type SpeedtestMode = "wan" | "lan" | "proxy";
export type SpeedtestTrigger = "manual" | "scheduled" | "capability";
export type SpeedtestProxySource = "cloudflare" | "vultr" | "cachefly";

export interface SpeedtestConfig {
  scheduleEnabled: boolean;
  scheduleIntervalMinutes: number;
  preferredServerId: string;
  preferredRegions: string[];
  minDownloadMbps: number | null;
  minUploadMbps: number | null;
  maxLatencyMs: number | null;
  alertEnabled: boolean;
  alertCooldownMinutes: number;
  alertOnManual: boolean;
  historyLimit: number;
  proxyGroup: string;
  proxySource: SpeedtestProxySource;
  proxyStreams: number;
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
  lastScheduledStatus: "ok" | "error" | null;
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
  | { phase: "ping"; message?: string; ms?: number; resolvedNode?: string }
  | { phase: "ping_done"; latencyMs: number; resolvedNode?: string }
  | { phase: "retry"; message: string }
  | { phase: "meta"; exitIp?: string; exitColo?: string; exitOrg?: string; streams?: number }
  | { phase: "down"; ms: number; mbps: number; avgMbps?: number; streams?: number }
  | { phase: "up"; ms: number; mbps: number }
  | { phase: "keepalive" }
  | { phase: "done"; record: SpeedtestRecord; thresholdPassed?: boolean; thresholdBreaches?: string[] }
  | { phase: "error"; error: string };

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

export const CURRENT_PROXY_TARGET = "__current__";

export const PROXY_SOURCE_OPTIONS: ReadonlyArray<{ value: SpeedtestProxySource; label: string }> = [
  { value: "cloudflare", label: "Cloudflare" },
  { value: "vultr", label: "Vultr" },
  { value: "cachefly", label: "CacheFly" },
];

export const SCHEDULE_INTERVAL_PRESETS: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 60, label: tr("1 小时") },
  { minutes: 180, label: tr("3 小时") },
  { minutes: 360, label: tr("6 小时") },
  { minutes: 720, label: tr("12 小时") },
  { minutes: 1440, label: tr("24 小时") },
];

interface ApiEnvelope<T> {
  success?: boolean;
  data?: T;
  message?: string;
  error?: string;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractMessage(body: unknown): string {
  if (!isObjectRecord(body)) return "";
  if (typeof body.message === "string" && body.message.trim()) return body.message.trim();
  if (typeof body.error === "string" && body.error.trim()) return body.error.trim();
  if (isObjectRecord(body.data)) {
    if (typeof body.data.message === "string" && body.data.message.trim()) return body.data.message.trim();
    if (typeof body.data.error === "string" && body.data.error.trim()) return body.data.error.trim();
  }
  return "";
}

async function parseErrorResponse(res: Response, fallback: string): Promise<string> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // 非 JSON 响应走状态码文案
  }
  const msg = extractMessage(body);
  if (msg) return msg;
  if (res.status === 401) return tr("请先登录后访问网络测速");
  if (res.status === 403) return tr("当前账号权限不足，无法执行该操作");
  if (res.status === 429) return tr("当前测速请求过于频繁，请稍后再试");
  if (res.status === 501) return tr("测速接口尚未启用或不可用");
  return `${fallback} (HTTP ${res.status})`;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function createTimedSignal(parent?: AbortSignal, timeoutMs = 15_000): { signal: AbortSignal; cleanup: () => void } {
  const ctrl = new AbortController();
  const onParentAbort = () => ctrl.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) {
      ctrl.abort(parent.reason);
    } else {
      parent.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  const timer = window.setTimeout(() => ctrl.abort(new DOMException("Timeout", "TimeoutError")), timeoutMs);
  return {
    signal: ctrl.signal,
    cleanup: () => {
      window.clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

export async function fetchSpeedtestDashboard(
  limit = 200,
  signal?: AbortSignal,
): Promise<SpeedtestDashboardResponse> {
  const safeLimit = Math.max(20, Math.min(500, Math.round(limit)));
  const timed = createTimedSignal(signal, 15_000);
  try {
    const res = await fetch(`/api/netdash/speedtest?limit=${safeLimit}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal: timed.signal,
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, tr("读取测速数据失败")));
    }
    const json = (await res.json()) as ApiEnvelope<SpeedtestDashboardResponse>;
    if (!json?.success || !json.data) {
      throw new Error(extractMessage(json) || tr("读取测速数据失败"));
    }
    return json.data;
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(tr("读取测速数据超时，请检查网络连接"));
    }
    if (err instanceof Error) throw err;
    throw new Error(tr("读取测速数据失败"));
  } finally {
    timed.cleanup();
  }
}

export async function saveSpeedtestConfig(
  patch: Partial<SpeedtestConfig>,
): Promise<{ config: SpeedtestConfig; message: string }> {
  const timed = createTimedSignal(undefined, 15_000);
  try {
    const res = await fetch("/api/netdash/speedtest", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(patch),
      signal: timed.signal,
    });
    if (!res.ok) {
      throw new Error(await parseErrorResponse(res, tr("保存测速配置失败")));
    }
    const json = (await res.json()) as ApiEnvelope<{ config: SpeedtestConfig; message?: string }>;
    if (!json?.success || !json.data?.config) {
      throw new Error(extractMessage(json) || tr("保存测速配置失败"));
    }
    return {
      config: json.data.config,
      message: json.data.message || tr("测速配置已保存"),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(tr("保存配置超时，请检查网络连接"));
    }
    if (err instanceof Error) throw err;
    throw new Error(tr("保存测速配置失败"));
  } finally {
    timed.cleanup();
  }
}

export async function deleteSpeedtestRecord(id: string): Promise<{ ok: boolean; error?: string }> {
  const cleanId = id.trim();
  if (!cleanId) return { ok: false, error: tr("缺少记录 ID") };
  const timed = createTimedSignal(undefined, 12_000);
  try {
    const res = await fetch(`/api/netdash/speedtest?id=${encodeURIComponent(cleanId)}`, {
      method: "DELETE",
      credentials: "same-origin",
      signal: timed.signal,
    });
    if (!res.ok) {
      return { ok: false, error: await parseErrorResponse(res, tr("删除测速记录失败")) };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : tr("删除测速记录失败") };
  } finally {
    timed.cleanup();
  }
}

export async function clearSpeedtestHistory(): Promise<{ ok: boolean; error?: string }> {
  const timed = createTimedSignal(undefined, 12_000);
  try {
    const res = await fetch("/api/netdash/speedtest?all=1", {
      method: "DELETE",
      credentials: "same-origin",
      signal: timed.signal,
    });
    if (!res.ok) {
      return { ok: false, error: await parseErrorResponse(res, tr("清空测速历史失败")) };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : tr("清空测速历史失败") };
  } finally {
    timed.cleanup();
  }
}

export interface LanRecordPayload {
  downMbps: number;
  upMbps: number;
  latencyMs: number;
  jitterMs: number;
  downBytes?: number;
  upBytes?: number;
  target?: string;
  downSamples?: SpeedSample[];
  upSamples?: SpeedSample[];
}

export async function recordLanSpeedtest(
  payload: LanRecordPayload,
): Promise<{ ok: boolean; record?: SpeedtestRecord; error?: string }> {
  const timed = createTimedSignal(undefined, 12_000);
  try {
    const res = await fetch("/api/netdash/speedtest/lan/record", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
      signal: timed.signal,
    });
    if (!res.ok) {
      return { ok: false, error: await parseErrorResponse(res, tr("保存内网测速历史失败")) };
    }
    const json = (await res.json()) as ApiEnvelope<{ record?: SpeedtestRecord }>;
    return { ok: Boolean(json?.success), record: json.data?.record };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : tr("保存内网测速历史失败") };
  } finally {
    timed.cleanup();
  }
}

export async function lanPingOnce(idx: number, signal?: AbortSignal): Promise<Response> {
  const timed = createTimedSignal(signal, 8_000);
  try {
    return await fetch(`/api/netdash/speedtest/lan/ping?t=${Date.now()}-${idx}`, {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      signal: timed.signal,
    });
  } finally {
    timed.cleanup();
  }
}

export async function lanDownloadChunk(
  idx: number,
  bytes: number,
  signal?: AbortSignal,
): Promise<Response> {
  return fetch(`/api/netdash/speedtest/lan/down?bytes=${bytes}&w=${idx}&t=${Date.now()}`, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
}

export async function lanUploadChunk(
  payload: Blob,
  signal?: AbortSignal,
  timeoutMs = 10_000,
): Promise<number> {
  const timed = createTimedSignal(signal, timeoutMs);
  try {
    const res = await fetch(`/api/netdash/speedtest/lan/up?t=${Date.now()}`, {
      method: "POST",
      credentials: "same-origin",
      body: payload,
      signal: timed.signal,
    });
    if (res.status === 413) return 0;
    if (!res.ok) throw new Error(await parseErrorResponse(res, tr("内网上传测速失败")));
    const result = (await res.json()) as ApiEnvelope<{ bytes: number }>;
    if (!result.success || result.data?.bytes !== payload.size) {
      throw new Error(tr("服务端接收的上传字节数不匹配"));
    }
    return result.data.bytes;
  } finally {
    timed.cleanup();
  }
}

/** 构造不可压缩随机上传载荷，按浏览器 64 KiB getRandomValues 配额分段填充。 */
export function buildLanUploadPayload(byteLength: number): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(byteLength);
  const bytes = new Uint8Array(buffer);
  const blockSize = 65_536;
  const seed = new Uint8Array(blockSize);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(seed);
  } else {
    for (let i = 0; i < seed.length; i += 1) seed[i] = (i * 131 + 17) & 0xff;
  }
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    const end = Math.min(blockSize, bytes.length - offset);
    bytes.set(seed.subarray(0, end), offset);
  }
  return bytes;
}

export interface StreamSpeedtestPayload {
  mode: "wan" | "proxy";
  serverId?: string;
  node?: string;
  streams?: number;
  source?: SpeedtestProxySource;
}

/**
 * 通过同源 POST /api/netdash/speedtest/stream 读取实时 SSE 事件，
 * 支持空闲超时检测与 AbortController 立即中止。
 */
export async function streamSpeedtest(
  payload: StreamSpeedtestPayload,
  options: {
    signal: AbortSignal;
    idleTimeoutMs?: number;
    onEvent: (event: SpeedtestStreamEvent) => void;
  },
): Promise<{ terminalReceived: boolean }> {
  const idleTimeoutMs = options.idleTimeoutMs ?? 30_000;
  const internalCtrl = new AbortController();
  let timedOut = false;
  let terminalReceived = false;

  const onOuterAbort = () => internalCtrl.abort(options.signal.reason);
  if (options.signal.aborted) {
    internalCtrl.abort(options.signal.reason);
  } else {
    options.signal.addEventListener("abort", onOuterAbort, { once: true });
  }

  let idleTimer: number | undefined;
  const resetIdleTimer = () => {
    if (idleTimer !== undefined) window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(() => {
      timedOut = true;
      internalCtrl.abort(new DOMException("StreamIdleTimeout", "TimeoutError"));
    }, idleTimeoutMs);
  };

  resetIdleTimer();

  const processFrame = (rawFrame: string) => {
    const lines = rawFrame.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const jsonText = line.slice(5).trim();
      if (!jsonText) continue;
      let parsed: SpeedtestStreamEvent;
      try {
        parsed = JSON.parse(jsonText) as SpeedtestStreamEvent;
      } catch {
        continue;
      }
      if (parsed.phase === "done" || parsed.phase === "error") {
        terminalReceived = true;
      }
      options.onEvent(parsed);
    }
  };

  try {
    const response = await fetch("/api/netdash/speedtest/stream", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      credentials: "same-origin",
      body: JSON.stringify(payload),
      signal: internalCtrl.signal,
    });

    if (!response.ok) {
      throw new Error(await parseErrorResponse(response, tr("启动测速失败")));
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error(tr("浏览器不支持流式响应"));
    }

    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetIdleTimer();
      buffer += decoder.decode(value, { stream: true });
      const normalized = buffer.replace(/\r\n/g, "\n");
      buffer = normalized;
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        processFrame(rawEvent);
        boundary = buffer.indexOf("\n\n");
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      processFrame(buffer);
    }

    return { terminalReceived };
  } catch (err) {
    if (options.signal.aborted) {
      return { terminalReceived };
    }
    if (timedOut) {
      throw new Error(
        payload.mode === "proxy" ? tr("代理测速流超时，请切换节点重试") : tr("外网测速流超时，请重试"),
      );
    }
    if (isAbortError(err)) {
      return { terminalReceived };
    }
    if (err instanceof Error) throw err;
    throw new Error(tr("实时测速连接中断"));
  } finally {
    if (idleTimer !== undefined) window.clearTimeout(idleTimer);
    options.signal.removeEventListener("abort", onOuterAbort);
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatRecordTimestamp(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return "";
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatScheduleDateTime(tsMs: number | null | undefined): string {
  if (!tsMs || !Number.isFinite(tsMs)) return "—";
  const d = new Date(tsMs);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatIntervalLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "—";
  if (minutes % 1440 === 0) return tr("{0} 天", minutes / 1440);
  if (minutes % 60 === 0) return tr("{0} 小时", minutes / 60);
  return tr("{0} 分钟", Math.round(minutes));
}

export function mapRecordToHistoryItem(record: SpeedtestRecord): LiveSpeedHistoryItem {
  const target =
    record.target ||
    record.server ||
    (record.mode === "lan" ? "HomeOps" : record.mode === "proxy" ? tr("当前代理出口") : tr("自动节点"));
  return {
    id: record.id,
    type: record.mode,
    timestamp: formatRecordTimestamp(record.createdAt),
    tsMs: record.createdAt,
    downMbps: record.ok && record.downMbps != null ? record.downMbps : 0,
    upMbps: record.ok ? record.upMbps : null,
    downBytes: record.downBytes,
    upBytes: record.upBytes,
    latencyMs: record.latencyMs ?? 0,
    jitterMs: record.jitterMs ?? 0,
    target,
    source: record.source,
    downSamples: record.downSamples,
    upSamples: record.upSamples,
  };
}

function normalizeProxyGroupMode(type: string): ProxyGroup["mode"] {
  const lower = type.trim().toLowerCase();
  if (lower === "fallback") return "fallback";
  if (lower === "urltest" || lower === "url-test") return "url-test";
  if (lower === "loadbalance" || lower === "load-balance") return "load-balance";
  return "select";
}

/**
 * 将 /api/netdash/speedtest 返回的 proxy 上下文转换为原生 ProxyNodeTreeSelect 所需树结构，
 * 并在顶部提供「当前代理出口」直测项，不依赖主路由遥测快照。
 */
export function buildHomeopsProxyNodeTree(proxy: SpeedtestProxyContext | null): ProxyNodeTreeGroup[] {
  if (!proxy || !proxy.available) return [];

  const groups: ProxyGroup[] = proxy.nodes
    .filter((node) => node.isGroup && Array.isArray(node.members) && node.members.length > 0)
    .map((node) => ({
      id: node.name,
      name: node.name,
      icon: "",
      selected: node.now ?? "",
      options: node.members ?? [],
      mode: normalizeProxyGroupMode(node.type),
    }));

  const groupTree = buildProxyNodeTree(groups);
  const tree: ProxyNodeTreeGroup[] = [
    {
      id: "grp-__current__",
      label: tr("当前代理出口"),
      value: CURRENT_PROXY_TARGET,
      detail: proxy.hasConfiguredGroup ? tr("不切换「{0}」", proxy.configuredGroup) : tr("直测混合端口"),
      children: [],
    },
    ...groupTree,
  ];

  // 若配置了自定义名称的测速策略组，且其中有成员未出现在地区树中，补充进列表确保可选
  if (proxy.hasConfiguredGroup && proxy.configuredGroup) {
    const represented = new Set<string>();
    for (const grp of groupTree) {
      if (grp.value) represented.add(grp.value);
      for (const child of grp.children) represented.add(child.value);
    }
    const configuredEntry = proxy.nodes.find((n) => n.isGroup && n.name === proxy.configuredGroup);
    const extraMembers = (configuredEntry?.members ?? []).filter(
      (name) => name !== "DIRECT" && name !== "REJECT" && !represented.has(name),
    );
    if (extraMembers.length > 0) {
      tree.splice(1, 0, {
        id: `grp-speed-${proxy.configuredGroup}`,
        label: tr("测速组 · {0}", proxy.configuredGroup),
        value: null,
        children: extraMembers.map((name) => ({
          value: name,
          label: name,
          isCurrent: configuredEntry?.now === name,
        })),
      });
    }
  }

  // 若没有任何策略组，但存在独立节点，则平铺展示
  if (tree.length === 1) {
    const leaves = proxy.nodes.filter((n) => !n.isGroup);
    if (leaves.length > 0) {
      tree.push({
        id: "grp-all-nodes",
        label: tr("全部节点"),
        value: null,
        children: leaves.map((n) => ({
          value: n.name,
          label: n.name,
          isCurrent: false,
        })),
      });
    }
  }

  return tree;
}

export function formatProxySourceLabel(source: SpeedtestProxySource): string {
  const hit = PROXY_SOURCE_OPTIONS.find((item) => item.value === source);
  return hit ? hit.label : source;
}
