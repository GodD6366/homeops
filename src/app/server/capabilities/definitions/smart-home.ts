import { z } from 'zod';

import { CapabilityError } from '@/app/server/capabilities/registry';
import { smartHomeDashboard } from '@/app/server/smart-home/dashboard';
import { currentShare } from '@/app/server/smart-home/floorplan-share';

import type { CapabilityDefinition } from '@/app/server/capabilities/types';

const BASE = {
  domain: 'smartHome',
  feature: 'smartHome',
  scope: 'smartHome:read',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
} as const;

const FILTER = z.strictObject({
  query: z.string().trim().max(120).default(''),
  area: z.string().max(80).optional(),
  offset: z.number().int().nonnegative().default(0),
  history: z.boolean().default(false),
});

async function read() {
  try {
    return await smartHomeDashboard();
  } catch {
    throw new CapabilityError(502, '无法读取智能家居数据，请检查 HA 连接');
  }
}
export const smartHomeCapabilities: CapabilityDefinition[] = [
  {
    ...BASE,
    verb: 'share_status',
    title: '户型图分享状态',
    description: '查看只读户型分享是否生效、是否展示实时读数与动效及到期时间，不返回链接。访客可切换全部图层。链接管理和设备控制仅限所有者。',
    inputSchema: z.strictObject({}),
    handler: async () => {
      const share = await currentShare();
      return { active: !!share, live: share?.live ?? false, expiresAt: share?.expiresAt ?? null };
    },
  },
  {
    ...BASE,
    verb: 'overview',
    title: '智能家居概览',
    description: '查看用电、环境、设备数量与维护待办。',
    inputSchema: z.strictObject({}),
    handler: async () => {
      const { time, devices, areas, tasks, entities, warnings } = await read();
      return {
        time,
        devices,
        areas,
        warnings,
        total: entities.length,
        tasks: tasks.map((t) => ({ ...t, entity: entities.find((e) => e.id === t.id) })),
        readings: entities.filter((e) => ['能源', '环境'].includes(e.category)),
      };
    },
  },
  {
    ...BASE,
    verb: 'search',
    title: '查询家庭设备与历史',
    description: '按房间和关键词查询，每页 40 个实体。亮度、温湿度、开度、音量见 details，支持的模式与数值范围见 controls。此查询只读，设备操作仅限所有者在户型页进行。history=true 时每页 1 个实体并附近 30 天采样。',
    inputSchema: FILTER,
    handler: async ({ params }) => {
      const { query, area, offset, history } = FILTER.parse(params);
      const data = await read();
      const found = data.entities.filter(
        (e) =>
          (!area || area === e.area) &&
          [e.name, e.device, e.id, e.area, e.category].join(' ').toLowerCase().includes(query.toLowerCase()),
      );
      return {
        time: data.time,
        warnings: data.warnings,
        total: found.length,
        items: found.slice(offset, offset + (history ? 1 : 40)).map((e) => ({
          ...e,
          history: history ? (data.history[e.id] ?? []) : undefined,
        })),
      };
    },
  },
];
