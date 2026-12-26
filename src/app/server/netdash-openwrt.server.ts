import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoUbus } from '@/app/server/demo-appliances.server';
import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getNetDashSwrCachedResult, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { persistRouterMetricPoint } from '@/app/server/netdash-xiaomi.server';

import type { WanRateSample, XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

/**
 * OpenWrt（OpenWrt 25.12 + ubus + maofan 主题）只读数据源。
 *
 * 输出结构与小米路由器一致（共用 `XiaomiRouterDashboard`），
 * 这样面板、趋势与异常规则都不需要为源切换改形状。
 *
 * 数据来源（全部只读）：
 * - `system.board` / `system.info`  —— 型号、固件、运行时长、内存
 * - `maofan.snapshot`              —— WAN 实时速率与历史、连接表、客户端、CPU
 * - `luci.vantage.traffic.hosts`   —— 每 MAC 累计收发，差分得到设备速率
 * - `luci-rpc.getDHCPLeases`       —— MAC → 主机名
 */

const UBUS_NULL_SESSION = '00000000000000000000000000000000';
const REQUEST_TIMEOUT_MS = 8000;
const HISTORY_WINDOW_MS = 5 * 60_000;
const HISTORY_MAX_SAMPLES = 61;
/** 设备在这么多毫秒内有流量变化就算在线。 */
const DEVICE_ONLINE_WINDOW_MS = 3 * 60_000;
/** 硬件/固件信息变化极低，缓存 10 分钟避免每 5s 重复拉取。 */
const STATIC_BOARD_TTL_MS = 10 * 60_000;
/** DHCP 租约在主路由与 Nikki 之间共享，15 秒内不重复拉取。 */
export const OPENWRT_SHARED_LEASES_TTL_MS = 15_000;

type UbusResult = Record<string, unknown>;

interface UbusSession {
  sid: string;
}

interface SessionState {
  fingerprint: string;
  session: UbusSession | null;
  pending: Promise<UbusSession> | null;
  retryAfter: number;
  history: XiaomiRouterDashboard['history'];
  /** mac → 上一次累计计数，用于算每设备速率。 */
  trafficBaseline: Map<string, { rx: number; tx: number; at: number }>;
  trafficLastChange: Map<string, number>;
  lastDevices: XiaomiRouterDashboard['devices'];
  boardCache: { data: UbusResult; expiresAt: number } | null;
  lastLeases: UbusResult | null;
  lastLeasesAt: number;
  nikkiVersionCache: { data: UbusResult; expiresAt: number } | null;
}

const runtime = globalThis as typeof globalThis & {
  openwrtRouterSession?: SessionState;
};

function asRecord(value: unknown): UbusResult {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UbusResult)
    : {};
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function readSettings(): Promise<{ url: string; username: string; password: string }> {
  if (isDemoHome()) return { url: 'http://gateway.invalid', username: '', password: '' };
  const [configuredUrl, username, password] = await Promise.all([
    getResolvedAppSetting('OPENWRT_ROUTER_URL'),
    getResolvedAppSetting('OPENWRT_ROUTER_USERNAME'),
    getResolvedAppSetting('OPENWRT_ROUTER_PASSWORD'),
  ]);
  const rawUrl = typeof configuredUrl === 'string' && configuredUrl.trim()
    ? configuredUrl.trim()
    : '';
  if (typeof password !== 'string' || !password) {
    throw new Error('请先保存 OpenWrt 管理密码');
  }
  let base: URL;
  try {
    base = new URL(rawUrl);
  } catch {
    throw new Error('OpenWrt 地址格式无效，需形如 http://192.0.2.1');
  }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password
    || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('OpenWrt 地址必须是 HTTP 或 HTTPS 根地址');
  }
  return {
    url: `${base.origin}/ubus`,
    username: typeof username === 'string' && username.trim() ? username.trim() : 'root',
    password,
  };
}

export interface OpenWrtUbusRequest {
  object: string;
  method: string;
  args?: Record<string, unknown>;
  timeoutMs?: number;
  allowErrorCodes?: number[];
}

export type OpenWrtUbusCall = (call: OpenWrtUbusRequest) => Promise<UbusResult>;

function parseSingleUbusPayload(payload: UbusResult, call: OpenWrtUbusRequest): UbusResult {
  if (payload.error) {
    const error = asRecord(payload.error);
    // 快照在登录过期时也会返回 JSON-RPC 的 Access denied，沿用已有的一次会话刷新。
    if (error.code === -32002 && call.object === 'maofan' && call.method === 'snapshot') {
      throw Object.assign(new Error('OpenWrt 终端快照会话过期或权限不足'), { ubusCode: 6 });
    }
    if (error.code === -32002 && ['homeops.upload', 'homeops.chinadns', 'homeops.trace', 'homeops.route'].includes(call.object)) {
      // rpcd snapshots grants on login; refresh a session predating ACL changes once.
      throw Object.assign(
        new Error(call.object === 'homeops.upload' ? 'OpenWrt 上传限速权限不足' : 'OpenWrt 分流权限不足'),
        { ubusCode: 6 },
      );
    }
    throw new Error(`OpenWrt ubus 调用失败：${String(error.message ?? '未知错误')}`);
  }
  const result = asArray(payload.result);
  const code = asNumber(result[0]) ?? -1;
  if (code !== 0 && !call.allowErrorCodes?.includes(code)) {
    const err = new Error(code === 6 || code === 5
      ? 'OpenWrt 拒绝了该请求（会话失效或权限不足）'
      : `OpenWrt ubus ${call.object}.${call.method} 返回错误码 ${code}`) as Error & { ubusCode?: number };
    err.ubusCode = code;
    throw err;
  }
  return asRecord(result[1]);
}

async function ubusCall(url: string, sid: string, call: OpenWrtUbusRequest): Promise<UbusResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(call.timeoutMs ?? REQUEST_TIMEOUT_MS),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'call',
        params: [sid, call.object, call.method, call.args ?? {}],
      }),
    });
  } catch {
    // 不传播原始网络错误，避免把地址/凭据带进 UI。
    throw new Error('无法访问 OpenWrt ubus，请检查地址、网络与管理密码');
  }
  if (!response.ok) {
    throw new Error(`OpenWrt ubus 返回 HTTP ${response.status}`);
  }
  return parseSingleUbusPayload(asRecord(await response.json()), call);
}

/**
 * 利用 uhttpd-mod-ubus 原生 JSON-RPC 2.0 批量数组能力，将多条只读 RPC 合并为单次 HTTP POST。
 * 若上游返回非数组则自动降级为单条并发，保证不同固件版本兼容。
 */
async function ubusBatchCall(
  url: string,
  sid: string,
  calls: OpenWrtUbusRequest[],
): Promise<UbusResult[]> {
  if (calls.length === 0) return [];
  if (calls.length === 1) return [await ubusCall(url, sid, calls[0])];
  const timeoutMs = Math.max(...calls.map((c) => c.timeoutMs ?? REQUEST_TIMEOUT_MS));
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        calls.map((call, index) => ({
          jsonrpc: '2.0',
          id: index + 1,
          method: 'call',
          params: [sid, call.object, call.method, call.args ?? {}],
        })),
      ),
    });
  } catch {
    throw new Error('无法访问 OpenWrt ubus，请检查地址、网络与管理密码');
  }
  if (!response.ok) {
    throw new Error(`OpenWrt ubus 返回 HTTP ${response.status}`);
  }
  const raw = await response.json();
  if (!Array.isArray(raw)) {
    return Promise.all(calls.map((call) => ubusCall(url, sid, call)));
  }
  const byId = new Map<number, UbusResult>();
  for (const item of raw) {
    const rec = asRecord(item);
    const id = asNumber(rec.id);
    if (id != null) byId.set(id, rec);
  }
  return calls.map((call, index) => {
    const item = byId.get(index + 1) ?? asRecord(raw[index]);
    return parseSingleUbusPayload(item, call);
  });
}

async function login(url: string, username: string, password: string): Promise<UbusSession> {
  const result = await ubusCall(url, UBUS_NULL_SESSION, {
    object: 'session',
    method: 'login',
    args: { username, password },
  });
  const sid = typeof result.ubus_rpc_session === 'string' ? result.ubus_rpc_session : '';
  if (!sid) throw new Error('OpenWrt 登录失败，请确认管理密码');
  return { sid };
}

async function getSession(
  state: SessionState,
  url: string,
  username: string,
  password: string,
): Promise<UbusSession> {
  if (state.session) return state.session;
  if (state.pending) return state.pending;
  if (Date.now() < state.retryAfter) {
    throw new Error('OpenWrt 登录暂时冷却中，请稍后重试或更新管理密码');
  }
  state.pending = login(url, username, password)
    .then((session) => {
      state.session = session;
      return session;
    })
    .catch((error: unknown) => {
      state.retryAfter = Date.now() + 60_000;
      throw error;
    })
    .finally(() => { state.pending = null; });
  return state.pending;
}

function leaseNames(leases: unknown): Map<string, string> {
  const names = new Map<string, string>();
  for (const item of asArray(leases)) {
    const lease = asRecord(item);
    const mac = typeof lease.macaddr === 'string' ? lease.macaddr.trim().toLowerCase() : '';
    const hostname = typeof lease.hostname === 'string' ? lease.hostname.trim() : '';
    if (mac && hostname && hostname !== '*') names.set(mac, hostname);
  }
  return names;
}

interface TrafficHost { mac: string; rx: number; tx: number }

function trafficHosts(payload: UbusResult): TrafficHost[] {
  const hosts: TrafficHost[] = [];
  for (const item of asArray(payload.hosts)) {
    const host = asRecord(item);
    const mac = typeof host.mac === 'string' ? host.mac.trim().toLowerCase() : '';
    const rx = asNumber(host.rx) ?? 0;
    const tx = asNumber(host.tx) ?? 0;
    if (mac) hosts.push({ mac, rx, tx });
  }
  return hosts;
}

async function ensureOpenWrtSessionState(): Promise<{
  url: string;
  username: string;
  password: string;
  state: SessionState;
}> {
  const { url, username, password } = await readSettings();
  const fingerprint = createHash('sha256').update(JSON.stringify([url, username, password])).digest('hex');
  if (runtime.openwrtRouterSession?.fingerprint !== fingerprint) {
    runtime.openwrtRouterSession = {
      fingerprint,
      session: null,
      pending: null,
      retryAfter: 0,
      history: [],
      trafficBaseline: new Map(),
      trafficLastChange: new Map(),
      lastDevices: [],
      boardCache: null,
      lastLeases: null,
      lastLeasesAt: 0,
      nikkiVersionCache: null,
    };
  }
  return { url, username, password, state: runtime.openwrtRouterSession! };
}

/** 复用 OpenWrt ubus 登录态执行一次或一组 RPC 调用；仅在会话失效（错误码 5/6）时自动重登并重试一次。 */
export async function executeOpenWrtUbus<T>(
  runner: (
    call: OpenWrtUbusCall,
    state: SessionState,
    batchCall: (calls: OpenWrtUbusRequest[]) => Promise<UbusResult[]>,
  ) => Promise<T>,
): Promise<T> {
  const { url, username, password, state } = await ensureOpenWrtSessionState();
  if (isDemoHome()) {
    return runner(demoUbus, state, async requests => {
      const results = [];
      for (const request of requests) results.push(await demoUbus(request));
      return results;
    });
  }
  const runWithSid = (sid: string) => runner(
    (req) => ubusCall(url, sid, req),
    state,
    (calls) => ubusBatchCall(url, sid, calls),
  );

  const session = await getSession(state, url, username, password);
  try {
    return await runWithSid(session.sid);
  } catch (error) {
    const ubusCode = (error as { ubusCode?: number } | null)?.ubusCode;
    if (ubusCode !== 5 && ubusCode !== 6) throw error;
    state.session = null;
    const freshSession = await getSession(state, url, username, password);
    return runWithSid(freshSession.sid);
  }
}

/** maofan 的 WAN 样本是 [Unix 秒, RX B/s, TX B/s]。仅返回汇总数据，不透传客户端历史。 */
function wanSamples(snapshot: UbusResult): WanRateSample[] {
  const end = asNumber(asRecord(snapshot.latest_rate).time) ?? asNumber(snapshot.time);
  if (end === null) return [];
  return asArray(asRecord(snapshot.history).wan).flatMap(item => {
    const [time, rx, tx] = asArray(item);
    const seconds = asNumber(time);
    if (seconds === null || seconds > end || seconds < end - 15 * 60) return [];
    return [{ timestamp: seconds * 1000, download: asNumber(rx), upload: asNumber(tx) }];
  }).sort((a, b) => a.timestamp - b.timestamp);
}

/** 连接 ubus，通过 JSON-RPC Batch 读取一次完整快照；仅在会话失效时重登，不再对超时盲目重试。 */
export async function testOpenWrtRouterConnection(): Promise<XiaomiRouterDashboard> {
  const now = Date.now();
  const { state, board, info, snapshot, traffic, leases } = await executeOpenWrtUbus(
    async (_call, sessionState, batchCall) => {
      const needBoard = !sessionState.boardCache || sessionState.boardCache.expiresAt <= now;
      const calls: OpenWrtUbusRequest[] = [
        { object: 'system', method: 'info' },
        { object: 'maofan', method: 'snapshot', args: { history: true } },
        { object: 'luci.vantage.traffic', method: 'hosts' },
        { object: 'luci-rpc', method: 'getDHCPLeases' },
        ...(needBoard ? [{ object: 'system', method: 'board' }] : []),
      ];
      const results = await batchCall(calls);
      const [infoRes, snapshotRes, trafficRes, leasesRes, boardRes] = results;
      if (needBoard && boardRes) {
        sessionState.boardCache = { data: boardRes, expiresAt: now + STATIC_BOARD_TTL_MS };
      }
      sessionState.lastLeases = leasesRes;
      sessionState.lastLeasesAt = now;
      return {
        state: sessionState,
        board: sessionState.boardCache?.data ?? {},
        info: infoRes,
        snapshot: snapshotRes,
        traffic: trafficRes,
        leases: leasesRes,
      };
    },
  );

  const release = asRecord(board.release);
  const counters = asRecord(snapshot.counters);
  const rate = asRecord(snapshot.latest_rate);
  const connections = asRecord(snapshot.connections);
  const memory = asRecord(info.memory);

  const uptimeSeconds = asNumber(info.uptime);
  const at = asNumber(snapshot.uptime) ?? uptimeSeconds ?? 0;

  const cpuPercent = asNumber(snapshot.cpu_percent);
  const memTotal = asNumber(memory.total);
  const memAvailable = asNumber(memory.available) ?? asNumber(memory.free);
  const memoryUsage = memTotal && memAvailable != null && memTotal > 0
    ? Math.max(0, Math.min(1, 1 - memAvailable / memTotal))
    : null;

  const downloadRate = asNumber(rate.rx);
  const uploadRate = asNumber(rate.tx);

  // 每设备速率：用累计计数差分。`at` 变小说明路由器重启过，基线要重置。
  const names = leaseNames(asArray(leases.dhcp_leases));
  const devices: XiaomiRouterDashboard['devices'] = [];
  let rebooted = false;
  if (at > 0 && [...state.trafficBaseline.values()].some((base) => base.at > at)) rebooted = true;
  if (rebooted) {
    state.trafficBaseline.clear();
    state.trafficLastChange.clear();
  }

  for (const host of trafficHosts(traffic)) {
    const previous = state.trafficBaseline.get(host.mac);
    let rxPerSecond: number | null = null;
    let txPerSecond: number | null = null;
    if (previous && at >= previous.at) {
      const seconds = Math.max(1, at - previous.at);
      const rxDelta = host.rx - previous.rx;
      const txDelta = host.tx - previous.tx;
      if (rxDelta >= 0 && txDelta >= 0) {
        rxPerSecond = Math.round(rxDelta / seconds);
        txPerSecond = Math.round(txDelta / seconds);
        if (rxDelta > 0 || txDelta > 0) state.trafficLastChange.set(host.mac, now);
      }
    }
    state.trafficBaseline.set(host.mac, { rx: host.rx, tx: host.tx, at });
    const changedAt = state.trafficLastChange.get(host.mac) ?? 0;
    const active = now - changedAt <= DEVICE_ONLINE_WINDOW_MS;
    devices.push({
      id: createHash('sha256').update(host.mac).digest('hex').slice(0, 16),
      mac: host.mac.toUpperCase(),
      name: names.get(host.mac) ?? host.mac.toUpperCase(),
      uploadBytesPerSecond: active ? txPerSecond ?? 0 : 0,
      downloadBytesPerSecond: active ? rxPerSecond ?? 0 : 0,
      onlineSeconds: active ? Math.round(Math.max(0, now - changedAt) / 1000) : null,
    });
  }

  devices.sort((left, right) => (
    (right.downloadBytesPerSecond ?? 0) + (right.uploadBytesPerSecond ?? 0)
    - (left.downloadBytesPerSecond ?? 0) - (left.uploadBytesPerSecond ?? 0)
  ));
  // 在线客户端包含没有瞬时流量的设备。hosts 只用来计算每台设备的速率。
  const onlineDevices = Array.isArray(snapshot.clients)
    ? snapshot.clients.filter(client => asRecord(client).online !== false).length
    : null;
  state.lastDevices = devices.slice(0, 100);

  const point = {
    timestamp: now,
    upload: uploadRate,
    download: downloadRate,
    onlineDevices,
    cpuLoad: cpuPercent,
    memoryUsage,
  };
  state.history = [
    ...state.history.filter((sample) => sample.timestamp > now - HISTORY_WINDOW_MS && sample.timestamp < now - 4000),
    point,
  ].slice(-HISTORY_MAX_SAMPLES);
  persistRouterMetricPoint(point);

  const boardSystem = typeof board.system === 'string' ? board.system : '';
  const model = typeof board.model === 'string' ? board.model : '';
  const hardware = [release.description, boardSystem || model].filter(Boolean).join(' · ') || null;

  return {
    hardware: hardware ? hardware.slice(0, 100) : null,
    firmware: typeof release.description === 'string' ? release.description.slice(0, 100) : null,
    authentication: 'SHA-256',
    updatedAt: now,
    history: state.history,
    wanHistory: wanSamples(snapshot),
    metrics: {
      connectionCount: asNumber(connections.count),
      connectionLimit: asNumber(connections.max),
      uptimeSeconds: uptimeSeconds ?? null,
      temperature: null,
      cpuLoad: cpuPercent,
      memoryUsage,
      onlineDevices,
      uploadBytesPerSecond: uploadRate,
      downloadBytesPerSecond: downloadRate,
      uploadedBytes: asNumber(counters.tx),
      downloadedBytes: asNumber(counters.rx),
    },
    devices: state.lastDevices,
  };
}

/** 面板开关与凭据缺失均在缓存读取前拦截，关闭后不再请求路由器。使用 SWR 避免 5s 边界阻塞。 */
export async function getNetDashOpenWrtSource() {
  const password = await getResolvedAppSetting('OPENWRT_ROUTER_PASSWORD');
  if (!password) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashSwrCachedResult(NETDASH_CACHE_KEYS.openwrt, 5000, 30_000, async () => {
    try {
      return { ok: true, disabled: false, data: await testOpenWrtRouterConnection(), error: null };
    } catch (error) {
      return {
        ok: false,
        disabled: false,
        data: null,
        error: error instanceof Error ? error.message : 'OpenWrt 读取失败',
      };
    }
  });
}

/** LuCI 社区版 Tailscale 只读接口。仅汇总状态，不传递节点清单、账户或登录链接。 */
export async function getOpenWrtTailscaleStatus() {
  const { url } = await readSettings();
  const luciUrl = new URL('/cgi-bin/luci/admin/services/tailscale', url).href;
  const { status, settings } = await executeOpenWrtUbus(async (call) => {
    const status = await call({ object: 'tailscale', method: 'get_status', timeoutMs: 5000 });
    const settings = status.status === 'running'
      ? await call({ object: 'tailscale', method: 'get_settings', timeoutMs: 5000 }).catch(() => null)
      : null;
    return { status, settings };
  });
  const online = status.status === 'running';
  const state = online ? 'running' : status.status === 'logout' ? 'logout'
    : status.status === 'not_installed' ? 'not_installed' : 'unavailable';
  const peers = Object.values(asRecord(status.peers)).map(asRecord).filter(peer => peer.online === true);
  // LuCI 的 linkadress 是直连端点（IP:port）或中继区域代号，空值不算中继。
  const links = peers.map(peer => peer.linkadress).filter((link): link is string => typeof link === 'string' && !!link);
  const addresses = [status.ipv4, status.ipv6].filter((ip): ip is string => typeof ip === 'string' && isIP(ip) !== 0);
  const routes = asArray(settings?.advertise_routes).filter((route): route is string =>
    typeof route === 'string' && isIP(route.split('/')[0]) !== 0 && /\/\d{1,3}$/.test(route));
  return {
    state, online, luciUrl, addresses,
    version: typeof status.version === 'string' ? status.version.slice(0, 80) : '',
    subnet: settings && Array.isArray(settings.advertise_routes) ? routes.join(', ') : null,
    peersOnline: online ? peers.length : null,
    directPeers: online ? links.filter(link => /:\d+$/.test(link)).length : null,
    relayPeers: online ? links.filter(link => !/:\d+$/.test(link)).length : null,
  };
}
