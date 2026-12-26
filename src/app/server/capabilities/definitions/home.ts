import { z } from 'zod';

import { CapabilityError } from '@/app/server/capabilities/registry';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import {
  getHomeServiceGroups,
  getHomeServiceWidgetOptions,
  getHomeServices,
  isBuiltInHomeService,
  prepareHomeServiceCreate,
  reorderHomeService,
  saveHomeServiceGroups,
  saveHomeServices,
  updateHomeService,
} from '@/app/server/home-services.server';
import {
  getHomeWidgetManifest,
  HOME_WIDGET_IDS as WIDGET_IDS,
  testHomeWidget,
} from '@/app/server/home-widgets/registry';
import { isValidServiceHref } from '@/app/utils/home-service-href';

import type { HomeWidgetId } from '@/app/types/home-service.type';

const widgetIdSchema = z.string().refine(
  (value): value is HomeWidgetId => WIDGET_IDS.has(value as HomeWidgetId),
  '未知首页 Widget ID',
);

const emptySchema = z.object({});
const widgetDescribeSchema = z.object({ id: widgetIdSchema });
const serviceIdSchema = z.string().min(1).max(64);

const tierSchema = z.enum(['primary', 'secondary']).describe('primary=首页直接展示，secondary=二级页面（默认）');
const groupSchema = z.string().min(1).max(32).regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
const accentSchema = z.enum(['cyan', 'green', 'amber', 'pink', 'violet']);

const serviceHrefSchema = z.string().trim().refine(isValidServiceHref, '请输入 HTTP(S) 地址或以 / 开头的站内路径')
  .describe('HTTP(S) 地址或站内路径，例如 /admin/netdash/v2/speed');

const serviceUpdateSchema = z.object({
  id: serviceIdSchema.describe('卡片 id，先用 home_services_list 或 home_services_describe 核对'),
  name: z.string().min(1).max(60).optional(),
  description: z.string().max(120).optional(),
  href: serviceHrefSchema.optional(),
  group: groupSchema.optional().describe('分组 id，来自 home_groups_list'),
  accent: accentSchema.optional(),
  enabled: z.boolean().optional().describe('false 为隐藏，卡片在编辑模式里仍可见'),
  tier: tierSchema.optional(),
  host: z.string().max(40).optional(),
  deploy: z.string().max(40).optional(),
  probePath: z.string().max(120).optional().describe('探活路径，如 /health。空字符串表示不探活。缺前导 / 时会补上'),
  iconUrl: z.string().optional().describe('图标的 http(s) 地址，空字符串用内置图标'),
  iconTreatment: z.enum(['normal', 'invert']).optional(),
  widgetId: widgetIdSchema.nullable().optional().describe('传 null 去掉 Widget，卡片变成纯链接。在线状态用 probe，其余 id 见 home_widgets_list'),
});

const serviceCreateSchema = z.object({
  name: z.string().min(1).max(60).describe('卡片名称，例如 Multica'),
  href: serviceHrefSchema,
  description: z.string().max(120).optional(),
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/).optional().describe('不传时按名称生成，Multica 会变成 multica'),
  group: groupSchema.optional().describe('分组 id。不传时公网地址归 public，局域网地址归 intranet。先用 home_groups_list 核对'),
  accent: accentSchema.optional().describe('不传时用 cyan'),
  enabled: z.boolean().optional().describe('不传时为显示'),
  tier: tierSchema.optional(),
  host: z.string().max(40).optional().describe('不传时用地址里的主机名'),
  deploy: z.string().max(40).optional(),
  probePath: z.string().max(120).optional().describe('仅在 widgetId=probe 时需要，如 /health'),
  iconUrl: z.string().optional(),
  iconTreatment: z.enum(['normal', 'invert']).optional(),
  widgetId: widgetIdSchema.nullable().optional().describe('不传表示纯链接，不挂数据。要显示在线状态再传 probe'),
});

const serviceReorderSchema = z.object({
  id: serviceIdSchema,
  direction: z.enum(['up', 'down']),
});

const servicesListSchema = z.object({
  tier: tierSchema.optional(),
  group: groupSchema.optional(),
  host: z.string().max(40).optional(),
  enabledOnly: z.boolean().optional(),
});

const groupsSaveSchema = z.object({
  groups: z.array(z.object({
    id: z.string().min(1).max(32).optional(),
    label: z.string().min(1).max(20),
    short: z.string().max(40).optional(),
  })).min(1).max(24),
});

const withBuiltIn = (cards: Awaited<ReturnType<typeof getHomeServices>>) =>
  cards.map((card) => ({ ...card, builtIn: isBuiltInHomeService(card.id) }));

function rethrowHomeServiceError(error: unknown): never {
  if (error instanceof CapabilityError) throw error;
  const message = error instanceof Error ? error.message : '保存首页卡片失败';
  const status = /服务卡片 .+ 不存在/.test(message) ? 404
    : /已存在|已有/.test(message) ? 409
      : /无效|不存在|不能为空|必须是/.test(message) ? 400
        : 500;
  throw new CapabilityError(status, message);
}

export const homeCapabilities: CapabilityDefinition[] = [
  {
    domain: 'home',
    verb: 'widgets_list',
    title: '列出首页 Widget 模块',
    description: '返回所有已注册的数据 Widget 及其非秘密元数据（含 Agent 约束）。',
    inputSchema: emptySchema,
    scope: 'home:widgets:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => ({ widgets: getHomeWidgetManifest() }),
  },
  {
    domain: 'home',
    verb: 'widgets_describe',
    title: '描述首页 Widget 模块',
    description: '读取指定 Widget 的配置键、敏感字段和迭代约束。',
    inputSchema: widgetDescribeSchema,
    scope: 'home:widgets:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { id } = params as z.infer<typeof widgetDescribeSchema>;
      return { widget: getHomeWidgetManifest(id)[0] };
    },
  },
  {
    domain: 'home',
    verb: 'widgets_test',
    title: '测试首页 Widget 模块',
    description: '执行一次只读数据抓取并返回脱敏后的首页展示结果。',
    inputSchema: widgetDescribeSchema,
    scope: 'home:widgets:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { id } = params as z.infer<typeof widgetDescribeSchema>;
      return { widget: await testHomeWidget(id), testedAt: Date.now() };
    },
  },
  {
    domain: 'home',
    verb: 'groups_list',
    title: '列出首页分组',
    description: '按首页展示顺序返回分组，并附带每个分组内的服务数量。',
    inputSchema: emptySchema,
    scope: 'home:widgets:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => {
      const [groups, services] = await Promise.all([getHomeServiceGroups(), getHomeServices()]);
      return {
        groups: groups.map((group) => ({
          ...group,
          serviceCount: services.filter((card) => card.group === group.id).length,
        })),
      };
    },
  },
  {
    domain: 'home',
    verb: 'groups_save',
    title: '保存首页分组',
    description: '覆盖保存首页分组（新建、改名、排序、删除）；分组内还有服务时禁止删除。',
    inputSchema: groupsSaveSchema,
    scope: 'home:services:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { groups } = params as z.infer<typeof groupsSaveSchema>;
      return { groups: await saveHomeServiceGroups(groups) };
    },
  },
  {
    domain: 'home',
    verb: 'services_list',
    title: '列出首页服务卡片',
    description: '返回首页服务卡片及其层级、主机、部署方式与 Widget 绑定关系（不含秘密凭据）。可按 tier/group/host 过滤。新增前先看一遍，相同地址不要再建。',
    inputSchema: servicesListSchema,
    scope: 'home:widgets:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { tier, group, host, enabledOnly } = params as z.infer<typeof servicesListSchema>;
      const services = withBuiltIn(await getHomeServices()).filter((card) => (
        (!tier || (card.tier ?? 'secondary') === tier)
        && (!group || card.group === group)
        && (!host || card.host === host)
        && (!enabledOnly || card.enabled)
      ));
      return { services, groups: await getHomeServiceGroups(), widgets: getHomeServiceWidgetOptions() };
    },
  },
  {
    domain: 'home',
    verb: 'services_describe',
    title: '读取单张首页服务卡片',
    description: '按 id 读取一张服务卡片的完整配置，用于修改前核对当前值。',
    inputSchema: z.object({ id: serviceIdSchema }),
    scope: 'home:widgets:read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { id } = params as { id: string };
      const card = withBuiltIn(await getHomeServices()).find((item) => item.id === id);
      if (!card) throw new Error(`服务卡片 ${id} 不存在`);
      return { service: card };
    },
  },
  {
    domain: 'home',
    verb: 'services_update',
    title: '修改首页服务卡片',
    description: '按 id 局部修改一张卡片。只传要改的字段。widgetId 传 null 会去掉 Widget，卡片变成纯链接。enabled 传 false 为隐藏。probePath 传空字符串表示不探活。',
    inputSchema: serviceUpdateSchema,
    scope: 'home:services:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { id, ...patch } = params as z.infer<typeof serviceUpdateSchema>;
      const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
      try {
        const services = withBuiltIn(await updateHomeService(id, defined));
        const service = services.find((card) => card.id === id);
        return { service, services };
      } catch (error) {
        rethrowHomeServiceError(error);
      }
    },
  },
  {
    domain: 'home',
    verb: 'services_create',
    title: '新增首页服务卡片',
    description: '新增一张首页服务卡片。最少传 name 和 href，例如 {"name":"Multica","href":"https://multica.example.com"}。不传 id 时按名称生成（Multica → multica）。不传 group 时站内路径归 core，公网地址归 public，局域网地址归 intranet。不传 widgetId 时是纯链接；要显示在线状态再传 widgetId="probe" 和 probePath。相同 id 或相同地址会拒绝，这时改用 home_services_update。分组先用 home_groups_list 核对。',
    inputSchema: serviceCreateSchema,
    scope: 'home:services:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: async ({ params }) => {
      const input = params as z.infer<typeof serviceCreateSchema>;
      try {
        const [services, groups] = await Promise.all([getHomeServices(), getHomeServiceGroups()]);
        const draft = prepareHomeServiceCreate(input, services, groups);
        const saved = withBuiltIn(await saveHomeServices([...services, draft]));
        const service = saved.find((card) => card.id === draft.id);
        if (!service) throw new CapabilityError(500, '卡片保存后未能读回');
        return { created: true, service, services: saved };
      } catch (error) {
        rethrowHomeServiceError(error);
      }
    },
  },
  {
    domain: 'home',
    verb: 'services_reorder',
    title: '调整首页服务卡片顺序',
    description: '在同组内把卡片上移或下移一位。',
    inputSchema: serviceReorderSchema,
    scope: 'home:services:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { id, direction } = params as z.infer<typeof serviceReorderSchema>;
      return { services: withBuiltIn(await reorderHomeService(id, direction)) };
    },
  },
  {
    domain: 'home',
    verb: 'services_delete',
    title: '删除首页服务卡片',
    description: '从首页删除一张卡片，内置卡片也可以删，删掉后不会自动加回来。必须传 confirm="CONFIRM"。暂时不展示用 home_services_update 把 enabled 设为 false。',
    inputSchema: z.object({ id: serviceIdSchema, confirm: confirmField('删除卡片必须显式确认，值为 CONFIRM') }),
    scope: 'home:services:write',
    confirmLabel: '删除服务卡片会让首页入口消失',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const { id } = params as { id: string };
      try {
        const services = await getHomeServices();
        if (!services.some((card) => card.id === id)) throw new Error(`服务卡片 ${id} 不存在`);
        return {
          deletedId: id,
          services: withBuiltIn(await saveHomeServices(services.filter((card) => card.id !== id))),
        };
      } catch (error) {
        rethrowHomeServiceError(error);
      }
    },
  },
];

// 兼容导出：旧代码从 home.ts 读取 Widget ID 集合。
export { WIDGET_IDS as HOME_WIDGET_IDS };
