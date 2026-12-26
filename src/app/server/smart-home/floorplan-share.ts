import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

import { getRepositories } from '@/app/server/repositories';

import type { HomePlan, NetworkPoint, Placement } from '@/app/server/smart-home/floorplan';
import type { PlanClient } from '@/app/server/smart-home/network-clients';

// 旧链接仅授权几何与动效，增加施工资料和网络图层后需由所有者重新分享。
const SHARE_KEY = 'smart-home:floorplan-share:v2';
const shareRecord = z.strictObject({
  nonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.number().int().positive(),
  live: z.boolean().default(false),
});

/** 配置库仅存随机数和期限。链接凭证只能由本站签发，和登录会话、API 令牌分开使用。 */
function sign(record: z.infer<typeof shareRecord>) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error('未配置签名密钥');
  const { nonce, expiresAt, live } = record;
  // 链接身份仅取决于随机数与期限，每次读取时从服务端核对当前分享范围。
  const token = createHmac('sha256', secret).update([SHARE_KEY, nonce, expiresAt].join(':')).digest('base64url');
  return { token, expiresAt, live };
}

export async function currentShare() {
  const result = shareRecord.safeParse(await getRepositories().appConfig.getJson(SHARE_KEY));
  return result.success && result.data.expiresAt > Date.now() ? sign(result.data) : null;
}

/** 只维护一个有效链接，多次打开或复制不延长有效期。 */
export async function startShare(days: 1 | 7 | 30, live = false) {
  const active = await currentShare();
  if (active) return active;
  const record = {
    live,
    nonce: randomBytes(32).toString('base64url'),
    expiresAt: Date.now() + days * 86_400_000,
  };
  const share = sign(record);
  await getRepositories().appConfig.upsertJson(SHARE_KEY, record);
  return share;
}

export async function stopShare() {
  await getRepositories().appConfig.delete(SHARE_KEY);
}

/** 只更新当前链接，不允许过期面板覆盖新链接或恢复已撤销链接。 */
export async function setShareLive(token: string, live: boolean) {
  const repo = getRepositories().appConfig;
  const record = await repo.getVersionedJson(SHARE_KEY);
  const parsed = shareRecord.safeParse(record?.value);
  if (!record || !parsed.success || parsed.data.expiresAt <= Date.now() || sign(parsed.data).token !== token) return null;
  const next = { ...parsed.data, live };
  return await repo.replaceJsonIfCurrent(SHARE_KEY, record.updatedAt, next) ? sign(next) : null;
}

export async function verifyShare(authorization: string | null) {
  const token = /^Floorplan ([A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
  if (!token) return null;
  const current = await currentShare();
  if (!current || !timingSafeEqual(Buffer.from(token), Buffer.from(current.token))) return null;
  return { expiresAt: current.expiresAt, live: current.live };
}

export const visitorItemId = (index: number) => 'p' + index;

/** 编号只在当前图内有效。保留显示用的设备类型，原始实体名和设备标识不出服务端。 */
export function visitorSlot(id: string, index: number, slot: number) {
  const domain = id.split('.')[0];
  if (!/^(light|sensor|binary_sensor|switch|fan|cover|climate|number|select|media_player|humidifier)$/.test(domain)) return '';
  return domain + '.' + visitorItemId(index) + '_' + slot;
}

function visibleLabel(text?: string) {
  return text?.replace(/(?:[a-f\d]{2}[:-]){5}[a-f\d]{2}|(?:\d{1,3}\.){3}\d{1,3}|[a-f\d]{12,}/gi, '•••');
}

function publicItem(item: Placement, index: number): Placement {
  const { zone, model, variant, x, z, yaw, base, width, height, depth, name, note, rodTravel } = item;
  const id = visitorItemId(index);
  const readings = item.readings.map((ref, slot) => visitorSlot(ref, index, slot));
  // 保留主灯、辅灯、双杆和传感器之间的相对位置，供同一套面板和动效解析。
  const channels = Object.fromEntries(Object.entries(item.channels ?? {}).flatMap(([key, ref]) => {
    const slot = item.readings.indexOf(ref);
    return readings[slot] ? [[key, readings[slot]]] : [];
  }));
  return {
    id, zone, model, variant, x, z, yaw, base, width, height, depth, rodTravel,
    name: visibleLabel(name), note: visibleLabel(note), readings, channels,
    deviceId: item.deviceId ? id : undefined,
  };
}

/** 网络节点和线路统一使用图内编号。仅提供界面需要的连接信息。 */
export function visitorNetwork(plan: HomePlan, nodes: NetworkPoint[]): NetworkPoint[] {
  const ids = new Map(plan.items.map(({ id }, index) => [id, visitorItemId(index)]));
  const client = (row: PlanClient): PlanClient => ({
    id: row.id, itemId: row.itemId ? ids.get(row.itemId) : undefined, name: visibleLabel(row.name) || '未命名设备',
    label: visibleLabel(row.label), band: row.band, online: row.online, source: row.source,
  });
  return nodes.map(node => ({
    name: visibleLabel(node.name) || '网络节点', model: visibleLabel(node.model), x: node.x, z: node.z,
    controller: node.controller, heightMm: node.heightMm, panelName: visibleLabel(node.panelName),
    clients: node.clients, sampledAt: node.sampledAt, uplink: node.uplink,
    devices: node.devices?.map(client), gateway: node.gateway?.map(client),
  }));
}

/** 房间特写、弱电箱和网络终端共用同一张编号表。 */
export function visitorPlan(plan: HomePlan): HomePlan {
  const ids = new Map(plan.items.map(({ id }, index) => [id, visitorItemId(index)]));
  const { version, widthMm, heightMm, outline, rooms, walls, doors, zones, items } = plan;
  return {
    version, widthMm, heightMm, outline,
    rooms: rooms.map(({ name, poly, tint, at }) => ({ name, poly, tint, at })),
    walls: walls.map(({ x1, y1, x2, y2, kind, thickness }) => ({ x1, y1, x2, y2, kind, thickness })),
    doors: doors.map(({ x1, y1, x2, y2, swing }) => ({ x1, y1, x2, y2, swing })),
    zones: zones.map(({ name, bounds, outline, walls, members, itemIds, angle, tilt }) => ({
      name, bounds, outline, walls, members, angle, tilt,
      itemIds: itemIds?.flatMap(id => ids.get(id) ?? []),
    })),
    items: items.map(publicItem),
    survey: plan.survey && {
      dimensions: plan.survey.dimensions,
      panels: plan.survey.panels.map(({ name, kind, at, controller, itemId }) => ({
        name, kind, at, controller, itemId: itemId ? ids.get(itemId) : undefined,
      })),
      routes: plan.survey.routes.map(({ kind, name, paths, frames, note }, index) => ({
        id: 'r' + index, name, kind, paths, frames, note: visibleLabel(note) ?? '',
      })),
    },
  };
}
