import { demoWiring } from '@/scripts/demo-wiring';
import type { ModelKey } from 'openhome-3d';
import type { HomePlan, Placement } from '@/app/server/smart-home/floorplan';
import type { HomeEntity, SmartHomeSnapshot } from '@/app/types/smart-home.type';
import type { MeshSnapshot } from '@/app/netdash/v2/telemetry';

type Layout = Pick<HomePlan, 'version' | 'rooms' | 'widthMm' | 'heightMm' | 'outline' | 'walls' | 'doors'>;

/** 和网络视图共用虚构住宅的墙体、分区和终端，所有读数均由公式生成。 */
export function demoHouse(layout: Layout, mesh: MeshSnapshot, now: number) {
  const areas = layout.rooms.map((room) => room.name);
  const zones = layout.rooms.map(({ name, poly }) => ({
    name,
    bounds: [...poly[0], ...poly[2]] as [number, number, number, number],
    angle: 0.4,
    tilt: 0.8,
  }));
  const items: Placement[] = [];
  const entities: HomeEntity[] = [];
  const history: SmartHomeSnapshot['history'] = {};
  type Details = Pick<Placement, 'base' | 'name' | 'yaw' | 'variant' | 'height' | 'width' | 'depth'>;
  function place(model: ModelKey, x: number, z: number, details: Partial<Details> = {}) {
    const zone = zones.find(({ bounds: [a,b,c,d] }) => x >= a && x <= c && z >= b && z <= d);
    if (!zone) throw new Error('演示家具超出布局范围');
    const item: Placement = { id: model + items.length, model, x, z, base: 0, yaw: 0, zone: zone.name, readings: [], ...details };
    items.push(item);
    return item;
  }
  function device(
    item: Placement,
    domain: string,
    state: string,
    details: HomeEntity['details'],
    controls: HomeEntity['controls'],
  ) {
    const id = domain + '.' + item.id;
    item.deviceId = item.id;
    item.readings.push(id);
    entities.push({
      id,
      domain,
      area: item.zone,
      device: item.name!,
      name: item.name!,
      deviceId: item.id,
      state,
      unit: '',
      updated: now,
      category: '设备',
      details,
      controls,
    });
    return item;
  }
  // 客厅沿两侧墙布置影音区，南侧留出从玄关通往卧室的通道。
  place('console', 6280, 1500, { yaw: 90, width: 2180 });
  const screen = place('tv', 6160, 1500, { yaw: 90, base: 820, name: '演示投影仪' });
  place('sofa', 9840, 1690, { yaw: -90 });
  place('mat', 8270, 1670, { width: 2350, depth: 2000 });
  place('drawer', 8680, 1660, { variant: 'stacked', base: 44, width: 900, depth: 480, height: 390, yaw: -90 });
  place('planter', 6900, 470);
  const speaker = device(
    place('speaker', 6280, 2390, { base: 540, yaw: 90, name: '演示音箱' }),
    'media_player', 'playing', { volume_level: .4 }, { features: 4 },
  );
  device(place('vent', 10280, 1720, { base: 2220, yaw: -90, name: '客厅空调', width: 1450 }),
    'climate', 'cool', { temperature: 24, current_temperature: 25, hvac_action: 'cooling' },
    { min: 16, max: 31, step: 1, modes: ['cool', 'heat', 'dry', 'fan_only', 'off'], features: 1 });
  const purifier = device(place('purifier', 3740, 620, { name: '空气净化器', yaw: -90 }),
    'fan', 'on', { percentage: 45 }, { features: 1 });

  // 书桌靠窗，屏幕、平板放在桌面上，主机和书架靠右墙。
  place('desk', 11550, 540, { width: 1730 });
  place('monitor', 11550, 390, { base: 756 });
  const tablet = place('tablet', 10980, 580, { base: 756, name: '演示平板' });
  const computer = place('computer', 12140, 450, { base: 756, name: '演示工作站' });
  place('officeChair', 11550, 1370, { yaw: 180 });
  place('shelves', 12510, 2310, { yaw: -90, width: 1850 });
  place('stool', 12150, 3660);
  place('planter', 10690, 2210);

  // 两间卧室共用左侧床头墙，衣柜错开布置，避免遮住床侧的过道。
  for (const [z, width, variant] of [[1940, 1800, 'mist'], [6830, 1500, 'sage']] as const) {
    place('bed', 1210, z, { width, yaw: 90, variant });
    for (const side of [-1, 1]) place('sideChest', 350, z + side * (width / 2 + 280), { yaw: 90 });
    place('mat', 2210, z, { width: 1650, depth: width + 400 });
  }
  place('wardrobe', 1460, 4020, { width: 2550, yaw: 180 });
  place('wardrobe', 3820, 6910, { width: 1980, yaw: -90, variant: 'warm' });
  place('planter', 3750, 8100);
  place('drawer', 1340, 4720, { width: 1740, depth: 480, height: 790 });
  const reader = place('tablet', 1690, 4720, { base: 790, name: '演示阅读器' });

  // 入户与餐区相连，餐桌两端保持通行，洗烘塔移入厨房边柜旁。
  place('door', 12690, 5300, { variant: 'lock', width: 980, yaw: -90 });
  place('entryCabinet', 11500, 4350, { width: 1900 });
  place('fullMirror', 12000, 6310, { yaw: 180 });
  place('mat', 12150, 5300, { width: 760, depth: 1100 });
  place('table', 7990, 5320);
  for (const x of [7670, 8310]) {
    place('chair', x, 4730);
    place('chair', x, 5910, { yaw: 180 });
  }
  place('washer', 4640, 8350, { yaw: 180 });
  place('dryer', 4640, 8350, { yaw: 180, base: 850 });
  place('cabinet', 6950, 8380, { width: 3900, yaw: 180 });
  place('sink', 5990, 8380, { base: 900, yaw: 180 });
  place('hob', 7920, 8380, { base: 900, yaw: 180 });
  place('hood', 7920, 8420, { base: 1810, yaw: 180 });
  place('upper', 7060, 8550, { width: 760, height: 720, yaw: 180, base: 1580 });
  place('rice', 7510, 6690, { base: 900 });
  place('fridge', 9420, 8380, { yaw: 180 });
  place('cabinet', 8290, 6690, { width: 2180, depth: 420 });
  place('planter', 9140, 6700, { base: 900 });

  // 两个卫浴间均用高位磨砂窗，镜柜与台盆在同一垂线上。
  for (const [x,z,yaw] of [[5680, 2160, -90], [10700, 8440, 180]] as const) {
    place('vanity', x, z, { yaw });
    place('mirrorCabinet', x + (yaw === -90 ? 165 : 0), z + (yaw === 180 ? 165 : 0), { base: 1130, yaw });
  }
  place('toilet', 5590, 1050, { yaw: -90 });
  place('shower', 4290, 670, { yaw: 90, variant: 'rain' });
  place('toilet', 11700, 8360, { yaw: 180, variant: 'smart' });
  place('shower', 12680, 7010, { yaw: -90, variant: 'rain' });

  // 漫游渲染根据窗框的宽高在外墙开洞。窗帘留在室内侧，避免与玻璃重合。
  for (const [x, z, width, base, height] of [
    [2160, 0, 2560, 600, 1690], [5100, 0, 910, 1510, 780], [8220, 0, 3020, 250, 2040],
    [11550, 0, 1720, 960, 1330], [2110, 8800, 2350, 680, 1610], [5970, 8800, 1370, 1380, 910],
    [11670, 8800, 1100, 1510, 780],
  ]) {
    place('windowFrame', x, z, { width, base, height, yaw: z ? 180 : 0, variant: base > 1500 ? 'frosted' : undefined });
  }
  for (const [x, z, width] of [[2160, 160, 2900], [2110, 8640, 2680], [8220, 160, 3290]]) {
    const curtain = place('curtain', x, z, { base: 60, width, height: 2310, yaw: z > 4400 ? 180 : 0 });
    curtain.name = curtain.zone + '窗帘';
    device(curtain, 'cover', 'open', { current_position: 82 }, { features: 15 });
  }
  for (const { x1, y1, x2, y2, swing } of layout.doors) {
    const x = (x1+x2)/2, z = (y1+y2)/2;
    const width = Math.hypot(x2-x1, y2-y1);
    const yaw = Math.atan2(y2-y1, x1-x2) * 180 / Math.PI;
    const bathroom = layout.rooms.find(room => {
      const [[left, top], , [right, bottom]] = room.poly;
      return room.tint === 'wet' && x >= left && x <= right && z >= top && z <= bottom;
    });
    const door = place(!swing ? 'portal' : bathroom ? 'glassDoor' : 'door', x, z,
      { width, yaw, variant: bathroom ? 'matte' : 'oak' });
    if (bathroom) door.zone = bathroom.name;
  }

  const lamps = zones.map(({ name, bounds: [a,b,c,d] }) => {
    const lamp = place('ceiling', (a+c)/2, (b+d)/2, { base: 2540, width: 430, variant: 'round',
      name: name === '书房' ? '演示智能灯' : name + '顶灯' });
    return device(lamp, 'light', ['客厅', '主卧', '次卧', '餐厅', '厨房', '书房', '玄关'].includes(name) ? 'on' : 'off',
      { brightness: 182, color_temp_kelvin: 4000 }, { dimmable: true, min: 2700, max: 6500, step: 1 });
  });
  // 与服务器、存储、容器页共用同一台虚构主机。放在现有物件之后，保留原有设备编号。
  const nas = place('evo4', 11060, 325, { base: 756, name: '飞牛 EVO 4 NAS' });
  nas.infraHostId = 'demo-host-0';
  const linked = [tablet, computer, lamps.find(lamp => lamp.zone === '书房')!, speaker, screen, reader];
  const bindings = mesh.nodes
    .flatMap((n) => n.devices ?? [])
    .map((device, i) => ({ mac: device.mac, itemId: linked[i].id }));
  function sensor(name: string, unit: string, base: number, category: HomeEntity['category'], area: string) {
    const id = 'sensor.demo' + entities.length;
    const deviceId = 'meter' + entities.length;
    const readings = Array.from({ length: 168 }, (_, hour) => ({
      time: now - (167 - hour) * 3600000,
      value: Number((base * (1 + Math.sin(hour / 4) * 0.09)).toFixed(1)),
    }));
    history[id] = readings;
    entities.push({
      id,
      name: category === '环境' ? '环境参数 ' + name : name,
      unit,
      category,
      area,
      deviceId,
      domain: 'sensor',
      device: category === '环境' ? area + ' ' + name : name,
      details: {},
      state: String(readings[167].value),
      updated: now,
    });
    return id;
  }
  sensor('家庭电表 本月用电量', 'kWh', 108, '能源', areas[0]);
  sensor('家庭电表 上一日用电量', 'kWh', 7, '能源', areas[0]);
  for (const [i, area] of areas.entries()) {
    sensor('温度', '°C', 22 + i, '环境', area);
    sensor('湿度', '%', 48 + i, '环境', area);
    sensor('PM2.5', 'μg/m³', 11 + i, '环境', area);
  }
  const filter = sensor('净化器 滤芯余量', '%', 12, '维护', purifier.zone);
  const snapshot: SmartHomeSnapshot = {
    entities,
    history,
    time: now,
    areas,
    devices: entities.length,
    warnings: [],
    tasks: [{ id: filter, priority: '计划', reason: '滤芯余量较低', action: '准备替换滤芯' }],
    directory: entities.map((e) => ({ id: e.deviceId, name: e.device, area: e.area, model: 'Demo ' + e.domain })),
  };
  const plan: HomePlan = {
    ...layout,
    zones,
    items,
    survey: {
      dimensions: { top: [4200, 1800, 4400, 2400], bottom: [4200, 5800, 2800], left: [4400, 4400], right: [4100, 2300, 2400] },
      ...demoWiring(),
    },
  };
  return { plan, snapshot, bindings };
}
