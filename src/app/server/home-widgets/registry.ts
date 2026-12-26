import { adguardHomeWidget } from '@/app/server/home-widgets/modules/adguard.server';
import { fnMediaHomeWidget } from '@/app/server/home-widgets/modules/fnmedia.server';
import { karakeepHomeWidget } from '@/app/server/home-widgets/modules/karakeep.server';
import { linkwardenHomeWidget } from '@/app/server/home-widgets/modules/linkwarden.server';
import { luckyHomeWidget } from '@/app/server/home-widgets/modules/lucky.server';
import { milocoHomeWidget } from '@/app/server/home-widgets/modules/miloco.server';
import { myspeedHomeWidget } from '@/app/server/home-widgets/modules/myspeed.server';
import { newApiHomeWidget } from '@/app/server/home-widgets/modules/newapi.server';
import { notebookHomeWidget } from '@/app/server/home-widgets/modules/notebook.server';
import { openClawHomeWidget } from '@/app/server/home-widgets/modules/openclaw.server';
import { openListHomeWidget } from '@/app/server/home-widgets/modules/openlist.server';
import { probeHomeWidget } from '@/app/server/home-widgets/modules/probe.server';
import { proxmoxHomeWidget } from '@/app/server/home-widgets/modules/proxmox.server';
import { surgeHomeWidget } from '@/app/server/home-widgets/modules/surge.server';
import { uptimeHomeWidget } from '@/app/server/home-widgets/modules/uptime.server';
import { failedWidget } from '@/app/server/home-widgets/shared';
import type { HomeWidgetContext, HomeWidgetManifest, HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';
import type { HomeWidgetId, HomeWidgetOption } from '@/app/types/home-service.type';

const modules = [
  luckyHomeWidget,
  fnMediaHomeWidget,
  linkwardenHomeWidget,
  karakeepHomeWidget,
  uptimeHomeWidget,
  milocoHomeWidget,
  proxmoxHomeWidget,
  adguardHomeWidget,
  openClawHomeWidget,
  myspeedHomeWidget,
  newApiHomeWidget,
  openListHomeWidget,
  notebookHomeWidget,
  surgeHomeWidget,
  probeHomeWidget,
] as const satisfies readonly HomeWidgetModule[];

const moduleMap = new Map<HomeWidgetId, HomeWidgetModule>(modules.map((module) => [module.id, module]));

export const HOME_WIDGET_IDS = new Set<HomeWidgetId>(modules.map((module) => module.id));

export const HOME_WIDGET_OPTIONS: HomeWidgetOption[] = modules.map((module) => ({
  id: module.id,
  label: module.label,
}));

export function listHomeWidgetModules(): readonly HomeWidgetModule[] {
  return modules;
}

export function getHomeWidgetModule(id: HomeWidgetId): HomeWidgetModule {
  const widgetModule = moduleMap.get(id);
  if (!widgetModule) throw new Error(`未知首页 Widget: ${id}`);
  return widgetModule;
}

export function getHomeWidgetManifest(id?: HomeWidgetId): HomeWidgetManifest[] {
  const selected = id ? [getHomeWidgetModule(id)] : modules;
  return selected.map((module) => ({
    id: module.id,
    label: module.label,
    description: module.description,
    version: module.version,
    configKeys: module.configKeys,
    sensitiveConfigKeys: module.sensitiveConfigKeys,
    agentInstructions: module.agentInstructions,
  }));
}

export async function testHomeWidget(id: HomeWidgetId, context?: HomeWidgetContext): Promise<HomeWidgetResult> {
  const widgetModule = getHomeWidgetModule(id);
  try {
    return await widgetModule.fetch(context);
  } catch (error) {
    console.error(`测试首页 ${id} Widget 失败:`, error instanceof Error ? error.message : String(error));
    return failedWidget(id, '数据暂不可用');
  }
}
