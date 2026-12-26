import type { NikkiDashboard } from '@/app/server/netdash-nikki.server';
import type { NetDashRecentDevice } from '@/app/server/netdash-device-store.server';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

/**
 * 汇总最近新接入或在线的局域网设备（基于 OpenWrt Nikki 或主路由数据）。
 */
export function summarizeRecentDevices(
  nikki: NikkiDashboard | null,
  router: XiaomiRouterDashboard | null = null,
  limit = 5,
): NetDashRecentDevice[] {
  const capped = Math.max(1, Math.min(limit, 20));
  if (nikki && nikki.devices.length > 0) {
    return [...nikki.devices]
      .sort((left, right) => right.firstSeenAt - left.firstSeenAt || right.lastSeenAt - left.lastSeenAt)
      .slice(0, capped)
      .map((device) => ({
        key: device.key,
        mac: device.mac,
        name: device.name,
        ipAddress: device.ip,
        vendor: device.vendor,
        seenOnIKuai: false,
        seenOnSurge: false,
        managed: device.managed,
        actuallyManaged: device.effectiveManaged,
        leaseStartedAt: device.firstSeenAt,
      }));
  }

  if (router && router.devices.length > 0) {
    const now = router.updatedAt || Date.now();
    return router.devices.slice(0, capped).map((device) => ({
      key: device.mac ? `mac:${device.mac.toUpperCase()}` : `id:${device.id}`,
      mac: device.mac.toUpperCase(),
      name: device.name,
      ipAddress: '',
      vendor: '',
      seenOnIKuai: false,
      seenOnSurge: false,
      managed: null,
      actuallyManaged: null,
      leaseStartedAt: device.onlineSeconds != null ? now - device.onlineSeconds * 1000 : now,
    }));
  }

  return [];
}
