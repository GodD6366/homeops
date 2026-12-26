import { isDemoHome } from '@/app/server/smart-home/private-site';
import { demoNetwork } from '@/app/server/demo-network.server';
import { detectNetDashAnomalies } from '@/app/server/netdash-anomaly.server';
import {
  getRecentAnomalyEvents,
  netdashAnomalyEventKey,
  recordNetDashAnomalies,
} from '@/app/server/netdash-anomaly-history.server';
import type { NetDashAnomalyEventRecord } from '@/app/server/netdash-anomaly-history.server';
import {
  notifyPendingNetDashCriticalAnomalies,
  notifyRecoveredNetDashCriticalAnomalies,
} from '@/app/server/netdash-notification.server';
import {
  createAdGuardClientFromEnv,
  hasAdGuardEnvConfig,
} from '@/app/server/netdash-adguard.server';
import {
  getNetDashSwrCachedResult,
  NETDASH_CACHE_KEYS,
} from '@/app/server/netdash-cache.server';
import { getNetDashChinaDnsSource } from '@/app/server/netdash-chinadns.server';
import type { ChinaDnsStatus } from '@/app/server/netdash-chinadns.server';
import {
  DEFAULT_NETDASH_CONFIG,
  getNetDashConfig,
  ROUTER_SOURCE_LABELS,
} from '@/app/server/netdash-config.server';
import type { NetDashConfig, RouterSource } from '@/app/server/netdash-config.server';
import { summarizeRecentDevices } from '@/app/server/netdash-device.server';
import {
  DEFAULT_DEVICE_OWNERS_CONFIG,
  getNetDashDeviceOwners,
  type NetDashDeviceOwnersConfig,
} from '@/app/server/netdash-device-owners.server';
import { resolveXiaomiTrafficNames } from '@/app/server/netdash-device-store.server';
import type { NetDashRecentDevice } from '@/app/server/netdash-device-store.server';
import { getNetDashNikkiSource } from '@/app/server/netdash-nikki.server';
import type { NikkiDashboard } from '@/app/server/netdash-nikki.server';
import { getNetDashOpenWrtSource } from '@/app/server/netdash-openwrt.server';
import { getNetworkServiceMonitor } from '@/app/server/netdash-service-probe.server';
import type { NetworkServiceMonitor } from '@/app/server/netdash-service-probe.server';
import type { AdGuardDashboard } from '@/app/server/netdash-adguard.server';
import type { NetDashAnomaly } from '@/app/server/netdash-anomaly.server';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

/** NetDash 聚合看板共享逻辑（HTTP 路由与能力注册表共用同一实现）。 */

export interface SourceResult<T> {
  ok: boolean;
  disabled?: boolean;
  data: T | null;
  error: string | null;
}

export interface NetDashSources {
  xiaomi: SourceResult<XiaomiRouterDashboard>;
  nikki: SourceResult<NikkiDashboard>;
  chinadns: SourceResult<ChinaDnsStatus>;
  adguard: SourceResult<AdGuardDashboard>;
  serviceTests: SourceResult<NetworkServiceMonitor>;
}

export interface NetDashResponse extends NetDashSources {
  demo?: boolean;
  /** 当前主路由数据源（面板标题、连接测试都按它走）。 */
  router: { source: RouterSource; label: string };
  recentDevices: NetDashRecentDevice[];
  anomalies: NetDashAnomaly[];
  anomalyHistory: NetDashAnomalyEventRecord[];
  deviceOwners: NetDashDeviceOwnersConfig;
  config: NetDashConfig;
  updatedAt: number;
}

const AGGREGATE_FRESH_TTL_MS = 5_000;
const AGGREGATE_STALE_TTL_MS = 30_000;
const SERVICE_TESTS_FRESH_TTL_MS = 5_000;
const SERVICE_TESTS_STALE_TTL_MS = 30_000;
const ADGUARD_FRESH_TTL_MS = 60_000;
const ADGUARD_STALE_TTL_MS = 180_000;

async function fetchSource<T>(name: string, factory: () => Promise<T>): Promise<SourceResult<T>> {
  try {
    const data = await factory();
    if (data == null) return { ok: false, data: null, error: `${name} 返回空数据` };
    return { ok: true, data, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : `${name} 请求失败`;
    return { ok: false, data: null, error: message };
  }
}

/**
 * 主路由固定使用 OpenWrt（ubus）；独立小米 Mesh 由 netdash-mesh.server.ts 单独读取。
 * 兼容沿用历史 `xiaomi-panel` 区块开关作为路由器总开关。
 */
async function getNetDashRouterSource(
  config: NetDashConfig,
): Promise<SourceResult<XiaomiRouterDashboard>> {
  if (config.enabledSections['xiaomi-panel'] === false) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashOpenWrtSource();
}

async function getNetDashNikkiPanelSource(
  config: NetDashConfig,
): Promise<SourceResult<NikkiDashboard>> {
  if (config.enabledSections['nikki-panel'] === false) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashNikkiSource();
}

async function getNetDashChinaDnsPanelSource(
  config: NetDashConfig,
): Promise<SourceResult<ChinaDnsStatus>> {
  if (config.enabledSections['chinadns-panel'] === false) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashChinaDnsSource();
}

async function getNetDashAdGuardPanelSource(
  config: NetDashConfig,
): Promise<SourceResult<AdGuardDashboard>> {
  if (config.enabledSections['adguard-panel'] === false || !hasAdGuardEnvConfig()) {
    return { ok: false, disabled: true, data: null, error: null };
  }
  return getNetDashSwrCachedResult(
    NETDASH_CACHE_KEYS.adguard,
    ADGUARD_FRESH_TTL_MS,
    ADGUARD_STALE_TTL_MS,
    () => fetchSource('AdGuard', () => createAdGuardClientFromEnv().getDashboard()),
  );
}

/**
 * 路由、DNS、代理数据源与服务探测（带 SWR 缓存，无异常记录副作用）。
 * 先拉主路由，再拉 Nikki，确保 OpenWrt 模式下共享同一轮 DHCP 租约与最新设备速率，消除冷启动竞态。
 */
export async function getNetDashSources(
  preloadedConfig?: NetDashConfig,
): Promise<NetDashSources> {
  const demo = await demoNetwork();
  if (demo) {
    const local = <T>(data: T) => ({ ok: true, data, error: null });
    return {
      xiaomi: local(demo.router), nikki: local(demo.nikki), chinadns: local(demo.chinadns),
      adguard: local(await createAdGuardClientFromEnv().getDashboard()), serviceTests: local(await getNetworkServiceMonitor()),
    };
  }
  const config = preloadedConfig ?? await getNetDashConfig().catch(() => DEFAULT_NETDASH_CONFIG);

  const [xiaomiResult, adguardResult, serviceTestsResult, chinadnsResult] = await Promise.allSettled([
    getNetDashRouterSource(config),
    getNetDashAdGuardPanelSource(config),
    config.enabledSections['network-services'] === false
      ? Promise.resolve<SourceResult<NetworkServiceMonitor>>({ ok: false, disabled: true, data: null, error: null })
      : getNetDashSwrCachedResult(
        NETDASH_CACHE_KEYS.serviceTests,
        SERVICE_TESTS_FRESH_TTL_MS,
        SERVICE_TESTS_STALE_TTL_MS,
        () => fetchSource('常用网络服务测试', getNetworkServiceMonitor),
      ),
    getNetDashChinaDnsPanelSource(config),
  ]);

  const nikkiResult = await getNetDashNikkiPanelSource(config)
    .catch((): SourceResult<NikkiDashboard> => ({ ok: false, data: null, error: 'Nikki 初始化失败' }));

  return {
    xiaomi: xiaomiResult.status === 'fulfilled'
      ? xiaomiResult.value
      : { ok: false, data: null, error: '路由器初始化失败' },
    nikki: nikkiResult,
    chinadns: chinadnsResult.status === 'fulfilled'
      ? chinadnsResult.value
      : { ok: false, data: null, error: 'ChinaDNS-NG 初始化失败' },
    adguard: adguardResult.status === 'fulfilled'
      ? adguardResult.value
      : { ok: false, data: null, error: 'AdGuard 初始化失败' },
    serviceTests: serviceTestsResult.status === 'fulfilled'
      ? serviceTestsResult.value
      : { ok: false, data: null, error: '常用网络服务测试初始化失败' },
  };
}

/**
 * 后台无人值守异常巡检：记录异常历史、推送新严重异常并在恢复后发送闭环通知。
 * 由 60s 后台采样调度器统一执行，不再阻塞大盘 HTTP 读请求。
 */
export async function runNetDashAnomalyInspection(
  preloaded?: { sources?: NetDashSources; config?: NetDashConfig; now?: number },
): Promise<NetDashAnomaly[]> {
  const now = preloaded?.now ?? Date.now();
  const config = preloaded?.config ?? await getNetDashConfig().catch(() => DEFAULT_NETDASH_CONFIG);
  const sources = preloaded?.sources ?? await getNetDashSources(config);
  const anomalies = detectNetDashAnomalies(
    { ...sources, now },
    config.ruleSeverities,
  ).filter((anomaly) => config.enabledRules[anomaly.ruleId]);

  let closedNotifiedCritical: Awaited<ReturnType<typeof recordNetDashAnomalies>>['closedNotifiedCritical'] = [];
  try {
    const recorded = await recordNetDashAnomalies(anomalies, now);
    closedNotifiedCritical = recorded.closedNotifiedCritical;
  } catch (error) {
    console.error('NetDash 异常历史持久化失败:', error);
  }

  const activeKeys = new Set(
    anomalies.map((anomaly) => netdashAnomalyEventKey(anomaly.ruleId, anomaly.entity, anomaly.service)),
  );
  try {
    await notifyPendingNetDashCriticalAnomalies(now, activeKeys);
  } catch (error) {
    console.error('NetDash 严重异常通知失败:', error);
  }

  if (closedNotifiedCritical.length > 0) {
    try {
      await notifyRecoveredNetDashCriticalAnomalies(closedNotifiedCritical);
    } catch (error) {
      console.error('NetDash 异常恢复通知失败:', error);
    }
  }

  return anomalies;
}

/** 完整聚合看板（纯只读聚合 + 5s Fresh / 30s Stale SWR 缓存，不阻塞于写库与外部通知）。 */
export async function getNetDashDashboardResult(): Promise<NetDashResponse> {
  return getNetDashSwrCachedResult(
    NETDASH_CACHE_KEYS.aggregate,
    AGGREGATE_FRESH_TTL_MS,
    AGGREGATE_STALE_TTL_MS,
    buildNetDashDashboardResult,
  );
}

async function buildNetDashDashboardResult(): Promise<NetDashResponse> {
  const config = await getNetDashConfig().catch(() => DEFAULT_NETDASH_CONFIG);
  const [sources, anomalyHistory, deviceOwners] = await Promise.all([
    getNetDashSources(config),
    getRecentAnomalyEvents(30).catch((error) => {
      console.error('读取 NetDash 异常历史失败:', error);
      return [] as NetDashAnomalyEventRecord[];
    }),
    getNetDashDeviceOwners().catch((error) => {
      console.error('读取设备归属配置失败:', error);
      return DEFAULT_DEVICE_OWNERS_CONFIG;
    }),
  ]);

  const anomalies = detectNetDashAnomalies(sources, config.ruleSeverities).filter(
    (anomaly) => config.enabledRules[anomaly.ruleId],
  );

  // 主路由设备流量 TOP 展示名：本地别名 > 路由器别名 > MAC。
  let xiaomi = sources.xiaomi;
  if (xiaomi.data && xiaomi.data.devices.length > 0) {
    try {
      const resolvedNames = await resolveXiaomiTrafficNames(xiaomi.data.devices);
      xiaomi = {
        ...xiaomi,
        data: {
          ...xiaomi.data,
          devices: xiaomi.data.devices.map((device) => ({
            ...device,
            name: resolvedNames.get(device.id)?.trim() || device.name,
          })),
        },
      };
    } catch (error) {
      console.error('应用路由器设备别名失败:', error);
    }
  }

  const recentDevices = summarizeRecentDevices(sources.nikki.data, xiaomi.data, 8);

  return {
    ...sources,
    demo: isDemoHome() || undefined,
    router: {
      source: config.routerSource,
      label: ROUTER_SOURCE_LABELS[config.routerSource],
    },
    xiaomi,
    recentDevices,
    anomalies,
    anomalyHistory,
    deviceOwners,
    config,
    updatedAt: Date.now(),
  };
}
