import { createHash, randomInt } from 'node:crypto';

import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { getRepositories } from '@/app/server/repositories';

/** 路由器分钟速率样本序列（B/s 与台数）：沿用历史序列名以平滑承接已落库趋势数据。 */
export const XIAOMI_METRIC_SERIES = {
  wanUp: 'xiaomi.wan.up',
  wanDown: 'xiaomi.wan.down',
  online: 'xiaomi.online',
} as const;

/** 分钟样本写入节流与留存：与 NetDash 分钟采样同粒度（60s 写入、7 天保留）。 */
const XIAOMI_SAMPLE_INTERVAL_MS = 60_000;
const XIAOMI_SAMPLE_RETENTION_MS = 7 * 24 * 60 * 60_000;

type XiaomiPersistState = { lastSampleAt: number; lastCleanupAt: number };
type RuntimeWithPersist = typeof globalThis & {
  xiaomiMeshSession?: SessionState;
  xiaomiMetricPersist?: XiaomiPersistState;
};

type RouterResponse = Record<string, unknown>;

type RouterSession = { token: string; authentication: 'SHA-256' | 'SHA-1' };
type SessionState = { fingerprint: string; session: RouterSession | null; pending: Promise<RouterSession> | null; retryAfter: number };
const runtime = globalThis as RuntimeWithPersist;

/**
 * 把最新速率点落库为分钟样本：最多 1 次/分钟（sampleAt 取整到分钟，仓储按 (series, sampleAt) 幂等去重），
 * 并顺带节流清理 7 天前旧样本（dev 模式无后台采样任务，留存清理也必须在这条写入路径上完成）。
 * 失败只记录日志，不影响面板读取。
 */
function persistMetricPoint(point: {
  timestamp: number;
  upload: number | null;
  download: number | null;
  onlineDevices: number | null;
}): void {
  const state = (runtime.xiaomiMetricPersist ??= { lastSampleAt: 0, lastCleanupAt: 0 });
  if (point.timestamp - state.lastSampleAt < XIAOMI_SAMPLE_INTERVAL_MS) return;
  state.lastSampleAt = point.timestamp;
  const sampleAt = BigInt(Math.floor(point.timestamp / XIAOMI_SAMPLE_INTERVAL_MS) * XIAOMI_SAMPLE_INTERVAL_MS);
  const writes: Array<{ series: string; sampleAt: bigint; value: number }> = [];
  const push = (series: string, value: number | null) => {
    if (value != null && Number.isFinite(value)) writes.push({ series, sampleAt, value });
  };
  push(XIAOMI_METRIC_SERIES.wanUp, point.upload);
  push(XIAOMI_METRIC_SERIES.wanDown, point.download);
  push(XIAOMI_METRIC_SERIES.online, point.onlineDevices);
  if (writes.length === 0) return;
  void getRepositories().netdash.createMetricSamples(writes)
    .then(async () => {
      if (point.timestamp - state.lastCleanupAt < 60 * 60_000) return;
      state.lastCleanupAt = point.timestamp;
      await getRepositories().netdash.deleteMetricSamplesOlderThan(
        BigInt(point.timestamp - XIAOMI_SAMPLE_RETENTION_MS),
      );
    })
    .catch((error: unknown) => console.error('小米速率样本写入失败:', error));
}

/** 供其它路由器数据源（如 OpenWrt）复用同一套分钟样本序列与缓存。 */
export const persistRouterMetricPoint = persistMetricPoint;

function asRecord(value: unknown): RouterResponse {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as RouterResponse : {};
}

function asNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

async function routerRequest(url: string, options?: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, {
      ...options,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error('http');
    return response;
  } catch {
    // 不传播含 stok、URL 或路由器原始响应的网络错误。
    throw new Error('无法访问小米路由器，请检查地址、网络及 HTTP/HTTPS 配置');
  }
}

async function routerJson(url: string, options?: RequestInit): Promise<RouterResponse> {
  const response = await routerRequest(url, options);
  try {
    return asRecord(await response.json());
  } catch {
    throw new Error('小米路由器未返回有效 JSON，请确认是原厂管理后台');
  }
}

async function loginRouter(root: string, password: string): Promise<RouterSession> {
  const page = await (await routerRequest(`${root}/web`)).text();
  const key = page.match(/\bkey\s*:\s*['"]([a-f\d]+)['"]/i)?.[1];
  const deviceId = page.match(/\bdeviceId\s*=\s*['"]([a-f\d:]+)['"]/i)?.[1];
  const mode = page.match(/\bnewEncryptMode\s*=\s*(?:parseInt\(\s*)?['"]?([01])/i)?.[1];
  if (!key || !deviceId || mode === undefined) throw new Error('无法识别此固件的登录算法，请检查管理后台兼容性');
  const algorithm = mode === '1' ? 'sha256' : 'sha1';
  const hash = (value: string) => createHash(algorithm).update(value).digest('hex');
  const nonce = `0_${deviceId}_${Math.floor(Date.now() / 1000)}_${randomInt(10000)}`;
  const login = await routerJson(`${root}/api/xqsystem/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: 'admin', password: hash(nonce + hash(password + key)), nonce, logtype: '2' }),
  });
  if (login.code !== 0 || typeof login.token !== 'string' || !login.token) {
    throw new Error('小米路由器登录失败，请确认管理密码；一分钟内暂停自动登录');
  }
  return { token: login.token, authentication: mode === '1' ? 'SHA-256' : 'SHA-1' };
}

async function getSession(state: SessionState, root: string, password: string): Promise<RouterSession> {
  if (state.session) return state.session;
  if (state.pending) return state.pending;
  if (Date.now() < state.retryAfter) throw new Error('小米路由器登录暂时冷却中，请稍后重试或更新管理密码');
  state.pending = loginRouter(root, password).then((session) => {
    state.session = session;
    return session;
  }).catch((error: unknown) => {
    state.retryAfter = Date.now() + 60_000;
    throw error;
  }).finally(() => { state.pending = null; });
  return state.pending;
}

/** 仅用于独立小米 Mesh AP 节点会话，登录失败时沿用一分钟冷却。 */
async function readXiaomiMesh(root: string, password: string) {
  const fingerprint = createHash('sha256').update(JSON.stringify([root, password])).digest('hex');
  if (runtime.xiaomiMeshSession?.fingerprint !== fingerprint) {
    runtime.xiaomiMeshSession = { fingerprint, session: null, pending: null, retryAfter: 0 };
  }
  const state = runtime.xiaomiMeshSession;
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = await getSession(state, root, password);
    const data = await routerJson(`${root}/;stok=${encodeURIComponent(session.token)}/api/misystem/devicelist`);
    if (data.code === 0) return { data, session };
    if (data.code !== 401 && data.code !== 403) throw new Error('当前固件不支持读取该项小米 Mesh 数据');
    if (state.session === session) state.session = null;
  }
  state.retryAfter = Date.now() + 60_000;
  throw new Error('小米 Mesh 会话已失效');
}

/** 仅访问本机配置的 Mesh 管理地址，凭据和令牌不返回给面板。 */
export async function readMeshDevices(origin: string) {
  const configured = process.env.NETDASH_MESH_URL;
  if (!configured || new URL(configured).origin !== origin) return null;
  const password = process.env.NETDASH_MESH_PASSWORD ||
    (process.env.NETDASH_MESH_USE_XIAOMI_PASSWORD === 'true' && await getResolvedAppSetting('XIAOMI_ROUTER_PASSWORD'));
  if (typeof password !== 'string' || !password) return null;
  const root = origin + '/cgi-bin/luci';
  const { data, session } = await readXiaomiMesh(root, password);
  // newstatus 还含无线网络配置，仅读取两项计数，禁止将原始响应转发或写日志。
  try {
    const status = await routerJson(`${root}/;stok=${encodeURIComponent(session.token)}/api/misystem/newstatus`);
    const five = asNumber(asRecord(status['5g']).online_sta_count);
    const two = asNumber(asRecord(status['2g']).online_sta_count);
    if (status.code === 0 && five != null && two != null && Number.isSafeInteger(five) &&
        Number.isSafeInteger(two) && five >= 0 && two >= 0) {
      return { list: data.list, stationCounts: { '5g': five, '2.4g': two } };
    }
  } catch {
    console.error('小米无线终端统计暂不可用，保留设备明细');
  }
  return { list: data.list, stationCounts: undefined };
}
