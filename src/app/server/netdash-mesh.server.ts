import { isIPv4 } from 'node:net';

import { z } from 'zod';

import { demoNetwork } from '@/app/server/demo-network.server';
import { getNetDashCachedResult } from '@/app/server/netdash-cache.server';
import { readMeshDevices } from '@/app/server/netdash-xiaomi.server';

import type { MeshBand, MeshSnapshot } from '@/app/netdash/v2/telemetry';

const NODE = z.object({
  leafs: z.array(z.unknown()).catch([]),
  ip: z.string().refine(isIPv4),
  hardware: z.string().max(40).catch('—'),
  onlines: z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number).pipe(z.number().int().nonnegative()).catch(-1),
  link_type: z.enum(['wired', 'wireless', 'unknown']).catch('unknown'),
});

const MAC = z.string().regex(/^([a-f0-9]{2}[:-]){5}[a-f0-9]{2}$/i)
  .transform(value => value.toUpperCase().replaceAll('-', ':'));
const DEVICE = z.object({
  type: z.union([z.number().int(), z.string().regex(/^\d+$/)]).transform(Number).optional().catch(undefined),
  mac: MAC, parent: z.union([MAC, z.literal('')]), online: z.coerce.number(),
  isap: z.coerce.number(), name: z.string().catch(''), oname: z.string().catch(''),
  ip: z.array(z.object({
    ip: z.string().refine(isIPv4), active: z.coerce.number().optional(),
    upspeed: z.coerce.number().nonnegative().optional(), downspeed: z.coerce.number().nonnegative().optional(),
  })),
});

// RP01 网线版的 AC 无射频，AP 本身也上报 type 1。其他固件枚举不同。
// 类型 9 的终端没有逐台频段数据，不能用全网数量反推。
function inferMeshBand(type: number | undefined, controller?: string): MeshBand | undefined {
  if (controller !== 'RP01') return;
  if (type === 1) return 'wired';
  if (type === 2) return '2.4g';
  if (type === 3) return '5g';
}

/** 用 AP 自身的 IP 与 MAC 建立对应关系。未知父节点不归给 AC，AP 自身不计入终端。 */
function attachDevices(nodes: MeshSnapshot['nodes'], raw: unknown) {
  if (!Array.isArray(raw)) return;
  const devices = raw.flatMap(item => {
    const result = DEVICE.safeParse(item);
    if (!result.success || result.data.online !== 1) return [];
    const info = result.data.ip.find(addr => addr.active === 1) ?? result.data.ip.find(addr => addr.active == null);
    return [{ ...result.data, info }];
  });
  const byIp = new Map(nodes.map(node => [node.ip, node]));
  const byMac = new Map<string, MeshSnapshot['nodes'][number]>();
  for (const device of devices) {
    const node = device.isap && device.info && byIp.get(device.info.ip);
    if (node) byMac.set(device.mac, node);
  }
  const root = nodes.find(n => n.uplink === 'root');
  const seen = new Set<string>();
  for (const node of nodes) {
    if (node === root || [...byMac.values()].includes(node)) node.devices = [];
  }
  for (const { isap, mac, info, name, oname, parent, type } of devices) {
    if (isap || seen.has(mac) || (!parent && !info)) continue;
    const node = parent ? byMac.get(parent) : root;
    if (!node?.devices) continue;
    seen.add(mac);
    node.devices.push({
      band: inferMeshBand(type, root?.model),
      mac, ip: info?.ip ?? '', name: ([name, oname].find(s => s && !MAC.safeParse(s).success) ?? '').slice(0,100),
      up: info?.upspeed, down: info?.downspeed,
    });
  }
}

/** 独立于 OpenWrt 主路由，读取小米原厂拓扑页中的节点和挂载终端数。 */
export async function getMeshSnapshot(): Promise<MeshSnapshot | null> {
  const demo = await demoNetwork();
  if (demo) return demo.mesh;
  const address = process.env.NETDASH_MESH_URL;
  if (!address) return null;
  return getNetDashCachedResult(`netdash:mesh:${address}`, 10_000, async () => {
    try {
      const url = new URL(address);
      if (!['http:', 'https:'].includes(url.protocol) || !isIPv4(url.hostname) ||
          !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname) ||
          url.username || url.password || url.search || url.hash) return null;
      const res = await fetch(new URL('/cgi-bin/luci/api/misystem/topo_graph', url), {
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) throw new Error('读取拓扑失败');
      const { graph } = z.object({ code: z.literal(0), graph: z.unknown() }).parse(await res.json());
      const nodes: MeshSnapshot['nodes'] = [];
      const seen = new Set<string>();
      function collect(raw: unknown, root = false) {
        const node = NODE.safeParse(raw);
        if (!node.success || seen.has(node.data.ip) || nodes.length >= 64) return;
        const { ip, hardware, onlines, link_type, leafs } = node.data;
        seen.add(ip);
        nodes.push({ ip, model: hardware, clients: onlines < 0 ? null : onlines, uplink: root ? 'root' : link_type });
        for (const leaf of leafs) collect(leaf);
      }
      collect(graph, true);
      let stationCounts: MeshSnapshot['stationCounts'];
      if (nodes.length) {
        try {
          const snapshot = await readMeshDevices(url.origin);
          stationCounts = snapshot?.stationCounts;
          attachDevices(nodes, snapshot?.list);
        } catch {
          console.error('读取小米 Mesh 终端明细失败，保留节点汇总');
        }
      }
      return nodes.length ? { sampledAt: Date.now(), nodes, stationCounts } : null;
    } catch {
      console.error('暂时无法获取小米 Mesh 拓扑');
      return null;
    }
  });
}
