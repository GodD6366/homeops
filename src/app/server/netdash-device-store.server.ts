import { getRepositories } from '@/app/server/repositories';

export interface NetDashDeviceSighting {
  key: string;
  mac: string;
  name: string;
  ipAddress: string;
  vendor: string;
  seenOnIKuai: boolean;
  seenOnSurge: boolean;
  managed: boolean | null;
  actuallyManaged: boolean | null;
  leaseStartedAt: number;
}

export type NetDashRecentDevice = NetDashDeviceSighting;

function isIpAddress(value: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.trim());
}

/** 小米路由器未设置别名时可能用 MAC 作为设备名，兼容冒号和连字符分隔。 */
function isMacAddress(value: string): boolean {
  return /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value.trim());
}

function isUsefulDeviceName(value: string): boolean {
  const name = value.trim();
  return Boolean(name)
    && name !== '未知设备'
    && name !== '未命名设备'
    && !isIpAddress(name);
}

function displayDeviceName(name: string, vendor: string, mac: string): string {
  const normalizedName = name.trim();
  if (isUsefulDeviceName(normalizedName)) return normalizedName;
  const suffix = mac.replace(/[^0-9a-f]/gi, '').slice(-4).toUpperCase();
  if (vendor.trim()) return `${vendor.trim()} 设备${suffix ? ` ${suffix}` : ''}`;
  return `未命名设备${suffix ? ` ${suffix}` : ''}`;
}

function normalizeMacKey(mac: string): string {
  return `mac:${mac.trim().replace(/-/g, ':').toUpperCase()}`;
}

/**
 * 解析小米设备流量 TOP 的展示名：本地别名 > 小米后台别名（devname）> MAC。
 * 同时确保有别名的设备已落库（renameDevice 依赖设备行存在）；
 * 对已有设备行只做补齐插入，不覆盖 iKuai/Surge 学到的更丰富信息。
 */
export async function resolveXiaomiTrafficNames(
  devices: Array<{ id: string; mac: string; name: string }>,
  now = Date.now(),
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (devices.length === 0) return names;

  const netdash = getRepositories().netdash;
  const withMac = devices.filter((device) => device.mac.trim().length > 0);
  const keyOf = new Map(withMac.map((device) => [device.id, normalizeMacKey(device.mac)]));

  if (withMac.length > 0) {
    const keys = [...keyOf.values()];
    try {
      const existing = new Set((await netdash.findDevicesByKeys(keys)).map((device) => device.deviceKey));
      const missing = withMac.filter((device) => !existing.has(keyOf.get(device.id)!));
      if (missing.length > 0) {
        await netdash.upsertDeviceSightings(
          missing.map((device) => ({
            deviceKey: keyOf.get(device.id)!,
            mac: device.mac.trim().replace(/-/g, ':').toUpperCase(),
            name: device.name,
            ipAddress: '',
            vendor: '',
            seenOnIKuai: false,
            seenOnSurge: false,
            managed: null,
            actuallyManaged: null,
          })),
          BigInt(now),
        );
      }
      const aliases = await netdash.findAliasesByKeys(keys);
      const aliasByKey = new Map(aliases.map((alias) => [alias.deviceKey, alias.name]));
      for (const device of devices) {
        const key = keyOf.get(device.id);
        const alias = key ? aliasByKey.get(key) : undefined;
        const backendName = device.name.trim();
        names.set(
          device.id,
          alias?.trim()
            ?? (isUsefulDeviceName(backendName) && !isMacAddress(backendName) ? backendName : ''),
        );
      }
      return names;
    } catch (error) {
      // 别名解析失败不影响大盘展示，退回后端原始名。
      console.error('解析小米设备别名失败:', error);
    }
  }

  for (const device of devices) names.set(device.id, '');
  return names;
}

export async function renameNetDashDevice(key: string, name: string): Promise<void> {
  const normalizedKey = key.trim();
  const normalizedName = name.trim();
  if (!normalizedKey || !normalizedName || normalizedName.length > 80) {
    throw new Error('设备名称格式无效');
  }

  const renamed = await getRepositories().netdash.renameDevice(normalizedKey, normalizedName);
  if (!renamed) throw new Error('设备不存在或已被移除');
}

export async function recordAndGetRecentDevices(
  sightings: NetDashDeviceSighting[],
  now = Date.now(),
  limit = 5,
): Promise<NetDashRecentDevice[]> {
  const selected = sightings
    .filter((device) => Boolean(device.key))
    .sort((left, right) => right.leaseStartedAt - left.leaseStartedAt || left.key.localeCompare(right.key))
    .slice(0, Math.max(1, Math.min(limit, 20)));
  if (!selected.length) return [];

  const netdash = getRepositories().netdash;
  const validSightings = sightings.filter((device) => Boolean(device.key));
  await netdash.upsertDeviceSightings(
    validSightings.map((device) => ({
      deviceKey: device.key,
      mac: device.mac,
      name: device.name,
      ipAddress: device.ipAddress,
      vendor: device.vendor,
      seenOnIKuai: device.seenOnIKuai,
      seenOnSurge: device.seenOnSurge,
      managed: device.managed,
      actuallyManaged: device.actuallyManaged,
    })),
    BigInt(now),
  );

  const aliases = await netdash.findAliasesByKeys(selected.map((device) => device.key));
  const aliasByKey = new Map(aliases.map((alias) => [alias.deviceKey, alias.name]));

  return selected.map((device) => ({
    ...device,
    name: displayDeviceName(aliasByKey.get(device.key) ?? device.name, device.vendor, device.mac),
  }));
}
