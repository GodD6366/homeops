import { getResolvedAppSetting } from '@/app/server/app-config.server';
import { invalidateNetDashCache, getNetDashSwrCachedResult, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { normalizeNetDashMac } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus, OPENWRT_SHARED_LEASES_TTL_MS } from '@/app/server/netdash-openwrt.server';
import { isIpExcluded } from '@/app/server/ip-rules.server';
import { getRepositories } from '@/app/server/repositories';
import type { NetDashDeviceRow } from '@/app/server/repositories/netdash.repository';

export type NikkiAccessMode = 'whitelist' | 'all' | 'none';

export interface NikkiDevice {
  key: string;
  mac: string;
  name: string;
  ip: string;
  vendor: string;
  online: boolean;
  inSpeed: number;
  outSpeed: number;
  managed: boolean;
  effectiveManaged: boolean;
  bypassed: boolean;
  isNew: boolean;
  firstSeenAt: number;
  lastSeenAt: number;
  leaseExpiresIn: number | null;
}

export interface NikkiDashboard {
  enabled: boolean;
  appVersion: string | null;
  coreVersion: string | null;
  mode: NikkiAccessMode;
  bypassIps: string[];
  whitelistCount: number;
  effectiveCount: number;
  totalDevices: number;
  newDevicesCount: number;
  devices: NikkiDevice[];
  updatedAt: number;
}

export interface NikkiLanAccessSection {
  name: string;
  index: number;
  enabled: boolean;
  dns: boolean;
  proxy: boolean;
  ips: string[];
  macs: string[];
}

export interface NikkiAccessControlState {
  mode: NikkiAccessMode;
  bypassIps: string[];
  whitelistMacs: string[];
  bypassSection: NikkiLanAccessSection | null;
  whitelistSection: NikkiLanAccessSection | null;
  fallbackSection: NikkiLanAccessSection | null;
}

const NIKKI_CACHE_TTL_MS = 5000;
const NIKKI_RELOAD_TIMEOUT_MS = 25_000;
const NEW_DEVICE_WINDOW_MS = 72 * 3600 * 1000;
const STALE_DEVICE_WINDOW_MS = 14 * 24 * 3600 * 1000;

const runtime = globalThis as typeof globalThis & {
  nikkiWriteQueue?: Promise<void>;
};

function enqueueNikkiWrite<T>(task: () => Promise<T>): Promise<T> {
  const prev = runtime.nikkiWriteQueue ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  runtime.nikkiWriteQueue = next.then(() => undefined, () => undefined);
  return next;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim());
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function asUciBool(value: unknown, defaultValue: boolean): boolean {
  if (value === undefined || value === null) return defaultValue;
  if (typeof value === 'boolean') return value;
  const text = String(value).trim();
  if (text === '1' || text === 'true') return true;
  if (text === '0' || text === 'false') return false;
  return defaultValue;
}

function isIpLike(value: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.trim());
}

function isMacLike(value: string): boolean {
  return /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value.trim());
}

function isUsefulName(value: string): boolean {
  const name = value.trim();
  return Boolean(name)
    && name !== '*'
    && name !== '未知设备'
    && name !== '未命名设备'
    && !isIpLike(name)
    && !isMacLike(name);
}

function displayDeviceName(candidates: string[], mac: string): string {
  for (const candidate of candidates) {
    if (isUsefulName(candidate)) return candidate.trim();
  }
  const suffix = mac.replace(/[^0-9a-f]/gi, '').slice(-4).toUpperCase();
  return `未命名设备${suffix ? ` ${suffix}` : ''}`;
}

export function parseNikkiAccessControlState(values: Record<string, unknown>): NikkiAccessControlState {
  const sections: NikkiLanAccessSection[] = [];
  for (const [key, raw] of Object.entries(values)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    if (item['.type'] && item['.type'] !== 'lan_access_control') continue;
    const name = typeof item['.name'] === 'string' && item['.name'] ? item['.name'] : key;
    const index = typeof item['.index'] === 'number' ? item['.index'] : sections.length;
    sections.push({
      name,
      index,
      enabled: asUciBool(item.enabled, true),
      dns: asUciBool(item.dns, false),
      proxy: asUciBool(item.proxy, false),
      ips: asStringArray(item.ip),
      macs: [...new Set(asStringArray(item.mac)
        .map((mac) => normalizeNetDashMac(mac)?.toLowerCase() ?? null)
        .filter((mac): mac is string => mac !== null))],
    });
  }
  sections.sort((a, b) => a.index - b.index);

  const cidrSections = sections.filter((section) => section.ips.some((ip) => ip.includes('/')));
  const fallbackSection = cidrSections.at(-1) ?? null;

  const bypassSection = sections.find((section) => (
    section !== fallbackSection
    && section.ips.length > 0
    && !section.dns
    && !section.proxy
  )) ?? null;

  const whitelistSection = sections.find((section) => (
    section !== fallbackSection
    && section !== bypassSection
    && (section.macs.length > 0 || section.ips.length === 0)
  )) ?? null;

  const bypassIps = [...new Set(
    sections
      .filter((section) => section !== fallbackSection && section.enabled && !section.dns && !section.proxy)
      .flatMap((section) => section.ips),
  )];

  let mode: NikkiAccessMode = 'none';
  if (fallbackSection && fallbackSection.enabled && fallbackSection.dns && fallbackSection.proxy) {
    mode = 'all';
  } else if (whitelistSection && whitelistSection.enabled && whitelistSection.dns && whitelistSection.proxy) {
    mode = 'whitelist';
  }

  return {
    mode,
    bypassIps,
    whitelistMacs: whitelistSection?.macs ?? [],
    bypassSection,
    whitelistSection,
    fallbackSection,
  };
}

export interface NikkiLeaseInput {
  mac: string;
  ip: string;
  hostname: string;
  expires: number | null;
}

export interface NikkiTrafficInput {
  mac: string;
  name: string;
  inSpeed: number;
  outSpeed: number;
  online: boolean;
}

export function buildNikkiDevices(params: {
  now: number;
  access: NikkiAccessControlState;
  leases: NikkiLeaseInput[];
  traffic: NikkiTrafficInput[];
  dbRows: NetDashDeviceRow[];
  aliases: Map<string, string>;
}): NikkiDevice[] {
  const { now, access, leases, traffic, dbRows, aliases } = params;
  const whitelistSet = new Set(access.whitelistMacs.map((mac) => mac.toUpperCase()));
  const leaseByMac = new Map<string, NikkiLeaseInput>();
  for (const lease of leases) {
    const mac = normalizeNetDashMac(lease.mac);
    if (!mac) continue;
    leaseByMac.set(mac, { ...lease, mac });
  }
  const trafficByMac = new Map<string, NikkiTrafficInput>();
  for (const item of traffic) {
    const mac = normalizeNetDashMac(item.mac);
    if (!mac) continue;
    trafficByMac.set(mac, { ...item, mac });
  }
  const dbByMac = new Map<string, NetDashDeviceRow>();
  for (const row of dbRows) {
    const mac = normalizeNetDashMac(row.mac);
    if (!mac) continue;
    dbByMac.set(mac, row);
  }

  const allMacs = new Set<string>([
    ...leaseByMac.keys(),
    ...trafficByMac.keys(),
    ...whitelistSet,
  ]);
  for (const [mac, row] of dbByMac) {
    if (now - Number(row.lastSeenAt) <= STALE_DEVICE_WINDOW_MS) {
      allMacs.add(mac);
    }
  }

  const devices: NikkiDevice[] = [];
  for (const mac of allMacs) {
    const key = `mac:${mac}`;
    const lease = leaseByMac.get(mac);
    const live = trafficByMac.get(mac);
    const db = dbByMac.get(mac);
    const ip = lease?.ip || db?.ipAddress || '';
    const vendor = db?.vendor || '';
    const online = Boolean(lease || live?.online || (live && (live.inSpeed > 0 || live.outSpeed > 0)));
    const inSpeed = live?.inSpeed ?? 0;
    const outSpeed = live?.outSpeed ?? 0;
    const managed = whitelistSet.has(mac);
    const bypassed = Boolean(ip) && isIpExcluded(ip, access.bypassIps);
    const effectiveManaged = !bypassed && (access.mode === 'all' || (access.mode === 'whitelist' && managed));
    const firstSeenAt = db ? Number(db.firstSeenAt) : now;
    const lastSeenAt = online ? now : (db ? Number(db.lastSeenAt) : now);
    const isNew = !managed && !bypassed && now - firstSeenAt <= NEW_DEVICE_WINDOW_MS;
    const name = displayDeviceName([
      aliases.get(key) ?? '',
      lease?.hostname ?? '',
      live?.name ?? '',
      db?.name ?? '',
    ], mac);

    devices.push({
      key,
      mac,
      name,
      ip,
      vendor,
      online,
      inSpeed,
      outSpeed,
      managed,
      effectiveManaged,
      bypassed,
      isNew,
      firstSeenAt,
      lastSeenAt,
      leaseExpiresIn: lease?.expires ?? null,
    });
  }

  devices.sort((a, b) => {
    if (a.isNew !== b.isNew) return a.isNew ? -1 : 1;
    if (a.online !== b.online) return a.online ? -1 : 1;
    const speedDiff = (b.inSpeed + b.outSpeed) - (a.inSpeed + a.outSpeed);
    if (speedDiff !== 0) return speedDiff;
    if (a.effectiveManaged !== b.effectiveManaged) return a.effectiveManaged ? -1 : 1;
    if (a.firstSeenAt !== b.firstSeenAt) return b.firstSeenAt - a.firstSeenAt;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  return devices;
}

const NIKKI_VERSION_TTL_MS = 10 * 60_000;
const NIKKI_DEVICE_TOUCH_INTERVAL_MS = 60_000;

export async function getNikkiDashboard(): Promise<NikkiDashboard> {
  const now = Date.now();
  const { proxySection, accessValues, versionInfo, leasesPayload, lastDevices } = await executeOpenWrtUbus(
    async (call, state, batchCall) => {
      const needVersion = !state.nikkiVersionCache || state.nikkiVersionCache.expiresAt <= now;
      const reuseLeases = Boolean(state.lastLeases && now - state.lastLeasesAt <= OPENWRT_SHARED_LEASES_TTL_MS);
      const [proxyRes, accessRes] = await batchCall([
        { object: 'uci', method: 'get', args: { config: 'nikki', section: 'proxy' }, allowErrorCodes: [4] },
        { object: 'uci', method: 'get', args: { config: 'nikki', type: 'lan_access_control' }, allowErrorCodes: [4] },
      ]);
      const [versionRes, leasesRes] = await Promise.all([
        needVersion
          ? call({ object: 'luci.nikki', method: 'version' }).catch(() => ({} as Record<string, unknown>))
          : Promise.resolve(state.nikkiVersionCache!.data),
        reuseLeases
          ? Promise.resolve(state.lastLeases!)
          : call({ object: 'luci-rpc', method: 'getDHCPLeases' }).catch(() => ({} as Record<string, unknown>)),
      ]);
      if (needVersion) {
        state.nikkiVersionCache = { data: versionRes, expiresAt: now + NIKKI_VERSION_TTL_MS };
      }
      if (!reuseLeases) {
        state.lastLeases = leasesRes;
        state.lastLeasesAt = now;
      }
      return {
        proxySection: (proxyRes.values && typeof proxyRes.values === 'object' ? proxyRes.values : {}) as Record<string, unknown>,
        accessValues: (accessRes.values && typeof accessRes.values === 'object' ? accessRes.values : {}) as Record<string, unknown>,
        versionInfo: versionRes,
        leasesPayload: leasesRes,
        lastDevices: state.lastDevices,
      };
    },
  );
  const access = parseNikkiAccessControlState(accessValues);
  const enabled = asUciBool(proxySection.enabled, true);

  const rawLeases = Array.isArray(leasesPayload.dhcp_leases) ? leasesPayload.dhcp_leases : [];
  const leases: NikkiLeaseInput[] = [];
  for (const item of rawLeases) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const mac = typeof record.macaddr === 'string' ? normalizeNetDashMac(record.macaddr) : null;
    if (!mac) continue;
    leases.push({
      mac,
      ip: typeof record.ipaddr === 'string' ? record.ipaddr.trim() : '',
      hostname: typeof record.hostname === 'string' ? record.hostname.trim() : '',
      expires: typeof record.expires === 'number' ? record.expires : null,
    });
  }

  const traffic: NikkiTrafficInput[] = lastDevices.map((device) => ({
    mac: device.mac,
    name: device.name,
    inSpeed: device.downloadBytesPerSecond ?? 0,
    outSpeed: device.uploadBytesPerSecond ?? 0,
    online: (device.downloadBytesPerSecond ?? 0) > 0 || (device.uploadBytesPerSecond ?? 0) > 0 || device.onlineSeconds !== null,
  }));

  const whitelistSet = new Set(access.whitelistMacs.map((mac) => mac.toUpperCase()));
  const candidateKeys = new Set<string>([
    ...leases.map((item) => `mac:${item.mac}`),
    ...traffic.map((item) => `mac:${normalizeNetDashMac(item.mac) ?? item.mac}`),
    ...Array.from(whitelistSet, (mac) => `mac:${mac}`),
  ]);

  const netdash = getRepositories().netdash;
  const leaseByMac = new Map(leases.map((item) => [item.mac, item]));
  const trafficByMac = new Map(traffic.map((item) => [normalizeNetDashMac(item.mac) ?? item.mac, item]));

  const sightings = [...candidateKeys].map((deviceKey) => {
    const mac = deviceKey.slice(4);
    const lease = leaseByMac.get(mac);
    const live = trafficByMac.get(mac);
    const managed = whitelistSet.has(mac);
    const ip = lease?.ip ?? '';
    const bypassed = Boolean(ip) && isIpExcluded(ip, access.bypassIps);
    const effectiveManaged = !bypassed && (access.mode === 'all' || (access.mode === 'whitelist' && managed));
    const name = displayDeviceName([lease?.hostname ?? '', live?.name ?? ''], mac);
    return {
      deviceKey,
      mac,
      name,
      ipAddress: ip,
      vendor: '',
      seenOnIKuai: false,
      seenOnSurge: false,
      managed,
      actuallyManaged: effectiveManaged,
    };
  });

  if (sightings.length > 0) {
    await netdash.upsertDeviceSightings(sightings, BigInt(now), {
      minTouchIntervalMs: NIKKI_DEVICE_TOUCH_INTERVAL_MS,
    });
  }

  const keys = [...candidateKeys];
  const [dbRows, aliasRows] = await Promise.all([
    netdash.findDevicesByKeys(keys),
    netdash.findAliasesByKeys(keys),
  ]);
  const aliases = new Map(aliasRows.map((row) => [row.deviceKey, row.name]));

  const devices = buildNikkiDevices({
    now,
    access,
    leases,
    traffic,
    dbRows,
    aliases,
  });

  return {
    enabled,
    appVersion: typeof versionInfo.app === 'string' ? versionInfo.app : null,
    coreVersion: typeof versionInfo.core === 'string' ? versionInfo.core : null,
    mode: access.mode,
    bypassIps: access.bypassIps,
    whitelistCount: access.whitelistMacs.length,
    effectiveCount: devices.filter((device) => device.effectiveManaged).length,
    totalDevices: devices.length,
    newDevicesCount: devices.filter((device) => device.isNew).length,
    devices,
    updatedAt: now,
  };
}

export async function getNetDashNikkiSource() {
  const password = await getResolvedAppSetting('OPENWRT_ROUTER_PASSWORD');
  if (!password) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashSwrCachedResult(NETDASH_CACHE_KEYS.nikki, NIKKI_CACHE_TTL_MS, 30_000, async () => {
    try {
      return { ok: true, disabled: false, data: await getNikkiDashboard(), error: null };
    } catch (error) {
      return {
        ok: false,
        disabled: false,
        data: null,
        error: error instanceof Error ? error.message : 'Nikki 状态读取失败',
      };
    }
  });
}

async function commitAndReloadNikki(call: Parameters<Parameters<typeof executeOpenWrtUbus>[0]>[0]) {
  await call({ object: 'uci', method: 'commit', args: { config: 'nikki' } });
  await call({
    object: 'rc',
    method: 'init',
    args: { name: 'nikki', action: 'reload' },
    timeoutMs: NIKKI_RELOAD_TIMEOUT_MS,
  });
  invalidateNetDashCache(NETDASH_CACHE_KEYS.nikki, NETDASH_CACHE_KEYS.openwrt, NETDASH_CACHE_KEYS.aggregate);
}

/** 切换单台设备的 Nikki 代理接管状态。 */
export async function setNikkiDeviceManaged(macInput: string, enabled: boolean): Promise<{
  mac: string;
  enabled: boolean;
  mode: NikkiAccessMode;
}> {
  const normalizedMac = normalizeNetDashMac(macInput);
  if (!normalizedMac) {
    throw new Error('MAC 地址格式无效');
  }
  const macLower = normalizedMac.toLowerCase();

  return enqueueNikkiWrite(() => executeOpenWrtUbus(async (call) => {
    const accessRes = await call({
      object: 'uci',
      method: 'get',
      args: { config: 'nikki', type: 'lan_access_control' },
      allowErrorCodes: [4],
    });
    const accessValues = (accessRes.values && typeof accessRes.values === 'object' ? accessRes.values : {}) as Record<string, unknown>;
    const access = parseNikkiAccessControlState(accessValues);

    const nextMacs = enabled
      ? [...new Set([...access.whitelistMacs, macLower])]
      : access.whitelistMacs.filter((item) => item !== macLower);

    let whitelistSectionName = access.whitelistSection?.name ?? '';
    if (!whitelistSectionName && enabled) {
      const added = await call({
        object: 'uci',
        method: 'add',
        args: {
          config: 'nikki',
          type: 'lan_access_control',
          values: { enabled: '1', dns: '1', proxy: '1', mac: nextMacs },
        },
      });
      whitelistSectionName = typeof added.section === 'string' ? added.section : '';
    } else if (whitelistSectionName) {
      if (nextMacs.length > 0) {
        await call({
          object: 'uci',
          method: 'set',
          args: {
            config: 'nikki',
            section: whitelistSectionName,
            values: { enabled: '1', dns: '1', proxy: '1', mac: nextMacs },
          },
        });
      } else {
        await call({
          object: 'uci',
          method: 'delete',
          args: { config: 'nikki', section: whitelistSectionName, option: 'mac' },
          allowErrorCodes: [4],
        });
        await call({
          object: 'uci',
          method: 'set',
          args: {
            config: 'nikki',
            section: whitelistSectionName,
            values: { enabled: '0', dns: '1', proxy: '1' },
          },
        });
      }
    }

    // 单设备开关时：如果在「全部接管」下关闭某台设备，或「默认模式」下开启某台设备，切入「仅白名单」模式。
    let nextMode: NikkiAccessMode = access.mode;
    const shouldSwitchToWhitelist = (enabled && access.mode === 'none') || (!enabled && access.mode === 'all');
    if (shouldSwitchToWhitelist) {
      nextMode = nextMacs.length > 0 ? 'whitelist' : 'none';
      if (access.fallbackSection) {
        await call({
          object: 'uci',
          method: 'set',
          args: {
            config: 'nikki',
            section: access.fallbackSection.name,
            values: { enabled: '1', dns: '0', proxy: '0' },
          },
        });
      }
    }

    await commitAndReloadNikki(call);
    return { mac: normalizedMac, enabled, mode: nextMode };
  }));
}

/** 一键切换 Nikki 全局接入模式：whitelist（仅白名单）| all（全部接管）| none（默认模式）。 */
export async function setNikkiAccessMode(mode: NikkiAccessMode): Promise<{
  mode: NikkiAccessMode;
  whitelistCount: number;
}> {
  return enqueueNikkiWrite(() => executeOpenWrtUbus(async (call) => {
    const accessRes = await call({
      object: 'uci',
      method: 'get',
      args: { config: 'nikki', type: 'lan_access_control' },
      allowErrorCodes: [4],
    });
    const accessValues = (accessRes.values && typeof accessRes.values === 'object' ? accessRes.values : {}) as Record<string, unknown>;
    const access = parseNikkiAccessControlState(accessValues);

    if (!access.fallbackSection?.ips.length) {
      throw new Error('请先在 Nikki 中配置局域网网段');
    }
    if (access.whitelistSection) {
      const whitelistEnabled = mode !== 'none' && access.whitelistMacs.length > 0 ? '1' : '0';
      await call({
        object: 'uci',
        method: 'set',
        args: {
          config: 'nikki',
          section: access.whitelistSection.name,
          values: { enabled: whitelistEnabled, dns: '1', proxy: '1' },
        },
      });
    }

    const fallbackValues = mode === 'all'
      ? { enabled: '1', dns: '1', proxy: '1', ip: access.fallbackSection.ips }
      : { enabled: '1', dns: '0', proxy: '0', ip: access.fallbackSection.ips };

    await call({
      object: 'uci',
      method: 'set',
      args: {
        config: 'nikki',
        section: access.fallbackSection.name,
        values: fallbackValues,
      },
    });

    await commitAndReloadNikki(call);
    return { mode, whitelistCount: access.whitelistMacs.length };
  }));
}
