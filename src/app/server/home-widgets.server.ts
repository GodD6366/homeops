import { isDemoHome } from '@/app/server/smart-home/private-site';
import { getRepositories } from '@/app/server/repositories';
import { testHomeWidget } from '@/app/server/home-widgets/registry';
import type { HomeWidgetContext, HomeWidgetResult } from '@/app/server/home-widgets/types';

export { buildAdGuardHomeWidget } from '@/app/server/home-widgets/modules/adguard.server';
export { buildKarakeepHomeWidget } from '@/app/server/home-widgets/modules/karakeep.server';
export { buildOpenClawHomeWidget } from '@/app/server/home-widgets/modules/openclaw.server';
export { buildMySpeedHomeWidget } from '@/app/server/home-widgets/modules/myspeed.server';
export { buildNewApiHomeWidget, parseNewApiStatus } from '@/app/server/home-widgets/modules/newapi.server';
export { buildNotebookHomeWidget } from '@/app/server/home-widgets/modules/notebook.server';
export { buildOpenListHomeWidget, parseOpenListSettings } from '@/app/server/home-widgets/modules/openlist.server';
export { buildProbeHomeWidget, isProbeOnline } from '@/app/server/home-widgets/modules/probe.server';
export { resolveMilocoBaseUrl } from '@/app/server/home-widgets/modules/miloco.server';
export { buildSurgeHomeWidget } from '@/app/server/home-widgets/modules/surge.server';
export { buildUptimeRobotHomeWidget } from '@/app/server/home-widgets/modules/uptime.server';
export {
  getHomeWidgetManifest,
  getHomeWidgetModule,
  HOME_WIDGET_IDS,
  HOME_WIDGET_OPTIONS,
  listHomeWidgetModules,
  testHomeWidget,
} from '@/app/server/home-widgets/registry';
export type {
  HomeWidgetContext,
  HomeWidgetManifest,
  HomeWidgetModule,
  HomeWidgetResult,
  HomeWidgetStat,
} from '@/app/server/home-widgets/types';

const CACHE_TTL_MS = 15_000;
let cache: { expiresAt: number; data: HomeWidgetResult[] } | null = null;

function serviceOrigin(href: string): string {
  try {
    return new URL(href).origin;
  } catch {
    return href.replace(/\/+$/, '');
  }
}

/**
 * 只拉取已启用卡片挂上的 Widget。浏览器只访问本接口，服务地址由服务端代为请求。
 * 同一类型可以挂多张卡片，结果用 cardId 区分。
 */
export async function getHomeWidgets(): Promise<HomeWidgetResult[]> {
  if (cache && cache.expiresAt > Date.now()) return cache.data;
  const { getHomeServices } = await import('@/app/server/home-services.server');
  const services = await getHomeServices();
  const targets = services.filter((service) => service.enabled && service.widgetId);
  if (isDemoHome()) {
    const rows = await getRepositories().appConfig.getJson('demo-widgets');
    if (!Array.isArray(rows)) return [];
    return (rows as unknown as HomeWidgetResult[]).filter(row =>
      targets.some(service => service.id === row.cardId && service.widgetId === row.id));
  }
  const data: HomeWidgetResult[] = await Promise.all(targets.map(async (service) => {
    const context: HomeWidgetContext = {
      serviceUrl: serviceOrigin(service.href),
      probePath: service.probePath || undefined,
    };
    const result = await testHomeWidget(service.widgetId!, context);
    return { ...result, cardId: service.id };
  }));
  cache = { expiresAt: Date.now() + CACHE_TTL_MS, data };
  return data;
}
