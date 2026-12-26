import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';

import { getNetDashCachedResult } from '@/app/server/netdash-cache.server';
import { normalizeNetDashMac } from '@/app/server/netdash-config.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { getRepositories } from '@/app/server/repositories';
import { readPlanJson } from '@/app/server/smart-home/private-site';

import type { MeshDevice } from '@/app/netdash/v2/telemetry';
import type { Placement } from '@/app/server/smart-home/floorplan';

const bindings = z.object({
  version: z.literal(1),
  bindings: z.array(z.object({
    mac: z.string().transform(normalizeNetDashMac).pipe(z.string()),
    itemId: z.string().min(1),
    label: z.string().trim().min(1).max(60).optional(),
    gateway: z.boolean().optional(),
  })).max(500),
});
const clientKey = randomBytes(32);
const clientId = (mac: string) => createHmac('sha256', clientKey).update(mac).digest('hex').slice(0, 16);
type Binding = { itemId: string; label: string; gateway?: boolean };

export interface PlanClient {
  id: string;
  name: string;
  label?: string;
  itemId?: string;
  band?: MeshDevice['band'];
  source: 'mesh' | 'gateway';
  online: boolean | null;
}

/** 物件的身份和它接入哪个 AP 分开处理。只按私有绑定表定位，不按房间、IP 或相似名称猜测。 */
async function readBindings(items: Placement[]) {
  const result = new Map<string, Binding>();
  if (!items.length) return result;
  try {
    const rows = bindings.parse(await readPlanJson('network-bindings.json')).bindings;
    const byId = new Map(items.map(item => [item.id, item]));
    const seen = new Set<string>();
    for (const { mac, itemId, label, gateway } of rows) {
      const item = byId.get(itemId);
      if (seen.has(mac)) {
        result.delete(mac);
        continue;
      }
      seen.add(mac);
      if (item?.name) result.set(mac, { itemId, label: label || item.name, gateway });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('[floorplan] 网络点位绑定表不可用');
  }
  return result;
}

const host = z.object({
  mac: z.string().transform(normalizeNetDashMac),
  online: z.boolean(),
  access: z.string().optional().catch(undefined),
});

/** 仅为明确绑定主路由的设备查在线与离线表。未出现或查询失败时状态未知。 */
async function gatewayClients(entries: [string, Binding][]): Promise<PlanClient[]> {
  if (!entries.length) return [];
  let hosts: z.infer<typeof host>[] = [];
  try {
    hosts = await getNetDashCachedResult('netdash:floorplan:gateway', 10_000, async () => {
      const snapshot = await executeOpenWrtUbus(call => call({
        object: 'maofan', method: 'snapshot', args: { history: false },
      }));
      return [snapshot.clients, snapshot.offline_clients].flatMap(list =>
        Array.isArray(list) ? list.flatMap(row => {
          const parsed = host.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        }) : []);
    });
  } catch {
    console.error('[floorplan] 主路由终端状态暂时不可用');
  }
  return entries.map(([mac, { itemId, label }]) => {
    const state = hosts.find(device => device.mac === mac);
    return {
      id: clientId(mac), itemId, name: label, label, source: 'gateway',
      online: state?.online ?? null, band: state?.access === '有线' ? 'wired' : undefined,
    };
  });
}

function safeName(value?: string) {
  const name = value?.trim();
  if (!name || /^(?:未知设备|未命名设备)(?:\s+[\da-f]{4})?$/i.test(name) ||
    /(?:[\da-f]{2}[:-]){5}[\da-f]{2}|(?:\d{1,3}\.){3}\d{1,3}|[\da-f]{12}/i.test(name)) return '';
  return name.slice(0, 70);
}

/** 仅返回显示名、连接状态和户型物件编号。地址和原始 Mesh 数据保留在服务端。 */
export async function describeClients(devices: MeshDevice[], items: Placement[]) {
  const matches = await readBindings(items);
  const aliases = new Map<string, string>();
  if (devices.length) {
    try {
      const keys = devices.map(device => 'mac:' + device.mac);
      const rows = await getRepositories().netdash.findAliasesByKeys(keys);
      for (const row of rows) aliases.set(row.deviceKey, row.name);
    } catch {
      console.error('[floorplan] 网络设备别名暂时不可用，使用节点上报的名称');
    }
  }
  const describe = (device: MeshDevice): PlanClient => {
    const binding = matches.get(device.mac);
    const id = clientId(device.mac);
    const name = safeName(aliases.get('mac:' + device.mac)) || safeName(device.name) ||
      binding?.label || '未命名设备 ' + id.slice(0, 4).toUpperCase();
    return { id, name, band: device.band, source: 'mesh', online: true, itemId: binding?.itemId, label: binding?.label };
  };
  const attached = new Set(devices.map(device => device.mac));
  const gateway = await gatewayClients([...matches].filter(([mac, row]) => row.gateway && !attached.has(mac)));
  return { describe, gateway };
}
