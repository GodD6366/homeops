import { z } from 'zod';

import { applyPlacements } from '@/app/server/smart-home/placement';
import { readPlanFrame, readPlanJson } from '@/app/server/smart-home/private-site';
import { BINDINGS } from '@/app/utils/scene-controls';

const number = z.number().finite();
const point = z.tuple([number, number]);
const segment = z.object({ x1: number, y1: number, x2: number, y2: number });
const layout = z.object({
  version: z.literal(1),
  widthMm: number.positive(),
  heightMm: number.positive(),
  outline: z.array(point).min(3),
  rooms: z.array(z.object({ name: z.string(), poly: z.array(point).min(3), tint: z.string().optional(), at: point.optional() })),
  walls: z.array(segment.extend({ kind: z.string(), thickness: number.positive().max(600).optional() })),
  doors: z.array(segment.extend({ height: number.positive().max(2600).optional(), swing: z.union([z.literal(1), z.literal(-1)]).optional() })).default([]),
});
const size = number.positive().max(30000);
const placement = z.object({
  id: z.string().min(1),
  zone: z.string(),
  model: z.string(),
  variant: z.string().max(48).optional(),
  // 晾杆正常升降的上、下限原始读数，兼容上报方向相反的设备。
  rodTravel: z.tuple([number.min(0).max(100), number.min(0).max(100)])
    .refine(([up, down]) => up !== down).optional(),
  x: number, z: number,
  yaw: number.default(0),
  base: number.default(0),
  width: size.optional(), depth: size.optional(), height: size.optional(),
  name: z.string().optional(),
  note: z.string().optional(),
  deviceId: z.string().optional(),
  infraHostId: z.string().trim().min(1).max(160).optional(),
  readings: z.array(z.string()).default([]),
  channels: z.partialRecord(z.enum(BINDINGS), z.string().min(1)).optional(),
});
const interior = z.object({
  version: z.literal(1),
  zones: z.array(z.object({
    name: z.string(),
    bounds: z.tuple([number, number, number, number]),
    outline: z.array(point).min(3).optional(),
    walls: z.array(z.number().int().nonnegative()).optional(),
    members: z.array(z.string()).optional(),
    // 局部特写可跨越房间，仅引用已有模型，不复制设备或绑定。
    itemIds: z.array(z.string()).max(500).optional(),
    angle: number,
    tilt: number,
  })),
  items: z.array(placement).max(500),
});

export type Placement = z.infer<typeof placement>;
const position = z.tuple([number, number, number]);
const kind = z.enum(['power', 'ethernet']);
const chain = z.array(size.int()).min(1).max(50);
const frame = z.string().regex(/^[1-9](?:[frbl]|floor|roof)$/);
const survey = z.object({
  layout,
  zones: interior.shape.zones,
  positions: z.record(z.string(), point),
  pins: z.record(z.string(), point),
  dimensions: z.object({ top: chain, bottom: chain, left: chain, right: chain }),
  panels: z.array(z.object({
    name: z.string(), kind, at: position,
    itemId: z.string().min(1).optional(),
    controller: z.boolean().optional(),
  })),
  routes: z.array(z.object({
    id: z.string().min(1), name: z.string(), kind, note: z.string(),
    frames: z.array(frame).max(12),
    paths: z.array(z.object({ points: z.array(position).min(2).max(100), inferred: z.boolean().optional() })).min(1),
  })).max(500),
}).refine(({ layout, dimensions, routes }) => {
  const total = (values: number[]) => values.reduce((a, b) => a + b, 0);
  return total(dimensions.top) === layout.widthMm && total(dimensions.bottom) === layout.widthMm &&
    total(dimensions.left) === layout.heightMm && total(dimensions.right) === layout.heightMm &&
    new Set(routes.map(r => r.id)).size === routes.length;
});
export type Survey = Pick<z.infer<typeof survey>, 'dimensions' | 'panels' | 'routes'>;
export type HomePlan = z.infer<typeof layout> & z.infer<typeof interior> & { survey?: Survey };

/** 校准数据可独立撤下，尺寸链不闭合时回到同一套原图、设备与 AP 坐标。 */
async function readSurvey(read = readPlanJson) {
  try {
    return survey.parse(await read('survey.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[floorplan] 施工图校验失败，已使用原图');
    return null;
  }
}

/** 仅允许查看当前施工图引用的静态照片。 */
export async function readSurveyPhoto(id: string) {
  if (!frame.safeParse(id).success || !(await readSurvey())?.routes.some(r => r.frames.includes(id))) return null;
  try {
    return await readPlanFrame(id);
  } catch {
    console.error('[floorplan] 施工照片读取失败');
    return null;
  }
}

async function readInterior(read = readPlanJson): Promise<z.infer<typeof interior>> {
  try {
    const furniture = interior.parse(await read('interior.json'));
    const ids = new Set(furniture.items.map(item => item.id));
    if (ids.size !== furniture.items.length) throw new Error('户型模型标识重复');
    return furniture;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { version: 1, items: [], zones: [] };
  }
}

/** 只下发业主视图需要的几何与设备关联，剔除原始户型的 AP、地址和线路。 */
export async function readBasePlan(read = readPlanJson): Promise<HomePlan | null> {
  try {
    const plan = layout.parse(await read('floorplan.json'));
    const [furniture, calibration] = await Promise.all([readInterior(read), readSurvey(read)]);
    if (calibration) {
      const { layout, zones, positions, dimensions, panels, routes } = calibration;
      const items = furniture.items.map(item => {
        // 施工图给出箱体中心，模型的安装高度以底边为准。
        const panel = panels.find(p => p.itemId === item.id);
        if (panel && item.height) {
          const [x, z, center] = panel.at;
          return { ...item, x, z, base: center - item.height / 2 };
        }
        const [x, z] = positions[item.id] ?? [item.x, item.z];
        // 施工图带开启弧的门以第一端为合页，玻璃门模型的合页在局部 +X 端。
        if (item.model === 'glassDoor') {
          const door = layout.doors.find(d => d.swing &&
            Math.hypot((d.x1 + d.x2) / 2 - x, (d.y1 + d.y2) / 2 - z) < 50);
          if (door) {
            const yaw = Math.atan2(door.y2 - door.y1, door.x1 - door.x2) * 180 / Math.PI;
            return { ...item, x, z, yaw };
          }
        }
        return { ...item, x, z };
      });
      return { ...layout, zones, items, survey: { dimensions, panels, routes } };
    }
    return { ...plan, ...furniture };
  } catch {
    console.error('[smart-home] 无法读取户型或家具配置');
    return null;
  }
}

export async function readHomePlan(): Promise<HomePlan | null> {
  const plan = await readBasePlan();
  if (!plan) return null;
  try {
    return await applyPlacements(plan);
  } catch {
    console.error('[floorplan] 无法读取设备位置，使用校准图纸');
    return plan;
  }
}

const NETWORK = z.object({
  defaultApPins: z.record(z.string(), z.object({ x: number, y: number })),
  apAddresses: z.record(z.string(), z.string()),
  controllerId: z.string(),
});

/** 按同一份 Mesh 快照的父节点分组，保留拓扑计数与实际可列出的明细数。 */
export async function readPlanNetwork(live = true) {
  const { getMeshSnapshot } = await import('@/app/server/netdash-mesh.server');
  const { describeClients } = await import('@/app/server/smart-home/network-clients');
  const config = NETWORK.parse(await readPlanJson('floorplan.json'));
  const [mesh, calibration, furniture] = await Promise.all([
    live ? getMeshSnapshot() : null, readSurvey(), live ? readInterior() : { items: [] },
  ]);
  const { describe, gateway } = await describeClients(mesh?.nodes.flatMap(n => n.devices ?? []) ?? [], furniture.items);
  return Object.entries(config.defaultApPins).map(([name, point]) => {
    const node = mesh?.nodes.find(n => n.ip === config.apAddresses[name]);
    const controller = name === config.controllerId;
    const panel = controller ? calibration?.panels.find(p => p.controller) : undefined;
    const [x, z] = panel?.at ?? calibration?.pins[[point.x, point.y].join(',')] ?? [point.x, point.y];
    return {
      name, x, z, controller, heightMm: panel?.at[2], panelName: panel?.name,
      model: node?.model, clients: node?.clients, uplink: node?.uplink, sampledAt: mesh?.sampledAt,
      gateway: controller ? gateway : undefined,
      devices: node?.devices?.map(describe).sort((a, b) =>
        Number(!!b.itemId) - Number(!!a.itemId) || a.name.localeCompare(b.name, 'zh-CN')),
    };
  });
}

export type NetworkPoint = Awaited<ReturnType<typeof readPlanNetwork>>[number];
