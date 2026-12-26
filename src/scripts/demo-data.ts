import { demoLayout } from '@/scripts/demo-layout';
import { demoHouse } from '@/scripts/demo-house';
import type { MeshSnapshot } from '@/app/netdash/v2/telemetry';
import type { XiaomiRouterDashboard } from '@/app/types/netdash-xiaomi.type';

/** 本地演示的虚构数据，不读取环境变量或实例文件。 */
export function createDemoData(now = Date.now()) {
  const devices = ['平板', '工作站', '智能灯', '音箱', '投影仪', '阅读器'].map((name, i) => ({
    id: 'demo-' + i, mac: '02:00:00:00:01:0' + i, name: '演示' + name,
    downloadBytesPerSecond: (i + 1) * 120000, uploadBytesPerSecond: (6 - i) * 14000, onlineSeconds: 600 + i * 90,
  }));
  const people = ['橙子', '蓝莓', '青柠'].map((name, order) => ({
    id: 'person-' + order, name: '演示·' + name, order, color: ['amber', 'blue', 'emerald'][order],
  }));
  const owners = {
    updatedAt: now,
    people, assignments: Object.fromEntries(devices.map((d, i) => [d.mac, people[i % people.length].id])),
  };
  const router: XiaomiRouterDashboard = {
    hardware: 'Demo Gateway', firmware: '模拟数据', authentication: 'SHA-256', updatedAt: now, devices,
    metrics: { uptimeSeconds: 86400, temperature: 39, onlineDevices: 6, cpuLoad: 0.25, memoryUsage: 0.47,
      uploadBytesPerSecond: 294000, downloadBytesPerSecond: 2520000, uploadedBytes: 120000000, downloadedBytes: 980000000 },
    history: Array.from({ length: 30 }, (_, i) => ({
      timestamp: now - (29 - i) * 60000, upload: 250000 + i * 1500, download: 2400000 + Math.round(800000 * Math.sin(i)),
      onlineDevices: 6, cpuLoad: 0.25, memoryUsage: 0.47,
    })),
  };
  const mesh: MeshSnapshot = {
    sampledAt: now,
    nodes: ['AC', 'AP-A', 'AP-B'].map((model, i) => ({
      model, ip: '192.0.2.' + (i + 1), uplink: i ? 'wired' : 'root', clients: i ? 3 : 0,
      devices: i ? devices.slice((i - 1) * 3, i * 3).map((d, j) => ({
        mac: d.mac, name: d.name, ip: '192.0.2.' + (10 * i + j), band: j === 2 ? '2.4g' : '5g',
        up: d.uploadBytesPerSecond, down: d.downloadBytesPerSecond,
      })) : [],
    })),
  };
  const floorplan = { layout: demoLayout(mesh), pins: {} };
  return { router, mesh, floorplan, owners, house: demoHouse(floorplan.layout, mesh, now) };
}

/** 一并生成两张视图、设备状态和网络关联，避免户型更新后还指向旧物件。 */
export function demoHomeConfig({ house, floorplan }: ReturnType<typeof createDemoData>) {
  const { items, zones, survey, ...layout } = house.plan;
  return {
    'demo-interior': {
      'interior.json': { version: 1, items, zones },
      'survey.json': { ...survey, layout, zones, positions: {}, pins: {} },
      'network-bindings.json': { version: 1, bindings: house.bindings },
    },
    'demo-house': house.snapshot,
    'demo-floorplan': floorplan.layout,
  };
}
