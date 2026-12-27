import * as THREE from 'three';

import { cabinetWithSinks, component, createCompactGeometry, createModel, OAK, parts } from 'openhome-3d';

import type { ModelMesh } from 'openhome-3d';
import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import type { HomePlan, Placement } from '@/app/server/smart-home/floorplan';
import type { DevicePose } from '@/app/server/smart-home/placement';

export const isCeiling = (item: Placement) => !!component(item.model).overhead;
/** 组合视角明确列出所属区域，避免后加入的房间出现在公共区域。 */
export function inRoom(zone: HomePlan['zones'][number] | undefined, target: string | Placement) {
  if (!zone) return true;
  // 房间组合可额外带上相邻门扇；仅指定 itemIds 的特写仍只显示清单内的模型。
  if (zone.itemIds && typeof target !== 'string') {
    if (zone.itemIds.includes(target.id)) return true;
    if (!zone.members) return false;
  }
  const name = typeof target === 'string' ? target : target.zone;
  return zone.members ? zone.members.includes(name) : zone.name === name;
}

export const WALL_HEIGHT = 2.62;

/** 图纸厚度优先。跨内外墙的连续墙面可以使用相同的厚度。 */
export function wallThickness(wall: HomePlan['walls'][number]) {
  return (wall.thickness ?? (wall.kind === 'exterior' ? 180 : 115)) / 1000;
}
const FLOOR_COLORS: Readonly<Record<string, number>> = {
  living: 0x958a81,
  bedroom: 0xe1e6ec,
  wet: 0xcddde2,
  tile: 0xf8fbff,
};

const isDevice = (item: Placement) => !!(item.name || item.deviceId || item.readings.length);

/** 用柜体局部坐标描述开孔。只匹配安装在本层台面上的槽，分享视图改写 ID 后也有效。 */
function definitionFor(item: Placement, items: Placement[], simple = false) {
  if (item.model !== 'cabinet') return component(item.model);
  const angle = THREE.MathUtils.degToRad(item.yaw);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const top = item.base + (simple ? item.height ?? 900 : 900);
  const sinks = items.filter(sink => sink.model === 'sink' && Math.abs(sink.base - top) <= 10 &&
    (!simple || isDevice(sink)));
  if (!sinks.length) return component(item.model);
  return cabinetWithSinks(sinks.map(sink => {
    const dx = sink.x - item.x, dz = sink.z - item.z;
    return {
      x: dx * cos - dz * sin, z: dx * sin + dz * cos, yaw: sink.yaw - item.yaw,
      width: sink.width, depth: sink.depth,
    };
  }));
}

/** 可查看的模型也属于设备，包括只读设备和仅接入网络的电脑。顶灯由独立图层控制。 */
export function createFurnitureLayer(items: Placement[], objects: Map<string, ModelMesh>) {
  // 电视柜后沿的网口在柜内，保留布线坐标，不在柜面上方画面板。分享图会改写 ID，按位置判断。
  const cabinets = items.filter(item => item.model === 'console').map(item =>
    new THREE.Box3().setFromObject(objects.get(item.id)!).expandByScalar(.015));
  const profiles = items.filter(item => item.model !== 'networkOutlet' ||
    !cabinets.some(box => box.containsPoint(objects.get(item.id)!.position))).map(item => {
    const mesh = objects.get(item.id)!;
    const definition = definitionFor(item, items, true);
    const device = isDevice(item);
    return { item, mesh, definition, device, full: mesh.geometry };
  });
  const reduced = new Map<string, THREE.BufferGeometry>();
  const visible = new Set<string>();
  const counters = profiles.filter(p => p.item.model === 'cabinet');
  const mounts = items.filter(item => item.model === 'sink' || item.model === 'cabinet').map(item => ({ ...item }));
  return {
    visible,
    // 编辑器始终使用完整模型；移动时只替换柜体几何，保持选取对象和材质不变。
    previewMount(id: string, pose: DevicePose) {
      const moved = mounts.find(item => item.id === id);
      if (!moved) return;
      Object.assign(moved, pose);
      for (const profile of counters) {
        const spec = mounts.find(item => item.id === profile.item.id)!;
        const replacement = createModel(spec, definitionFor(spec, mounts));
        replacement.material.dispose();
        profile.full.dispose();
        profile.mesh.geometry = profile.full = replacement.geometry;
      }
    },
    apply(mode: MapLayers['furniture']) {
      visible.clear();
      for (const { item, mesh, definition, device, full } of profiles) {
        if (mode !== 'full' && !device && !(mode === 'simple' && definition.landmark)) continue;
        visible.add(item.id);
        // 切换几何时保留网格身份，拾取、实时状态、材质和子部件无需重新绑定。
        if (mode !== 'full' && definition.compact && !reduced.has(item.id)) {
          const geometry = createCompactGeometry(item, definition);
          if (geometry) reduced.set(item.id, geometry);
        }
        mesh.geometry = mode === 'full' ? full : reduced.get(item.id) ?? full;
      }
    },
    dispose() {
      for (const { mesh, full } of profiles) mesh.geometry = full;
      for (const geometry of reduced.values()) geometry.dispose();
      reduced.clear();
    },
  };
}

/** 在外墙局部坐标系里按窗框开洞。保留窗台和窗洞进深，漫游碰撞仍按完整墙线处理。 */
function exteriorWall(line: HomePlan['walls'][number], windows: Placement[], length: number, thickness: number) {
  const ux = (line.x2 - line.x1) / (1000 * length), uz = (line.y2 - line.y1) / (1000 * length);
  const height = WALL_HEIGHT - .115;
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(length, 0);
  shape.lineTo(length, height);
  shape.lineTo(0, height);
  shape.closePath();
  for (const item of windows) {
    const dx = (item.x - line.x1) / 1000, dz = (item.z - line.y1) / 1000;
    const yaw = THREE.MathUtils.degToRad(item.yaw);
    if (Math.abs(dx * uz - dz * ux) > thickness / 2 + .16 ||
      Math.abs(ux * Math.sin(yaw) + uz * Math.cos(yaw)) > .01) continue;
    const center = dx * ux + dz * uz;
    const half = (item.width ?? 0) / 2000 - .014;
    const left = center - half, right = center + half;
    const bottom = Math.max(.001, item.base / 1000 - .115 + .023);
    const top = Math.min(height - .001, (item.base + (item.height ?? 1328)) / 1000 - .023 - .115);
    if (left <= 0 || right >= length || half <= 0 || top <= bottom) continue;
    const hole = new THREE.Path();
    hole.moveTo(left, bottom);
    hole.lineTo(left, top);
    hole.lineTo(right, top);
    hole.lineTo(right, bottom);
    hole.closePath();
    shape.holes.push(hole);
  }
  if (!shape.holes.length) return new THREE.BoxGeometry(length, height, thickness);
  return new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false })
    .translate(-length / 2, -height / 2, -thickness / 2);
}

/** 按原户型的毫米坐标铺地、开门和放置家具，不重建或移动网络图上的墙线。 */
export function makeStructure(plan: HomePlan, walking = false) {
  const root = new THREE.Group();

  const polygon = (points: number[][]) => new THREE.Shape(
    points.map(([x, z]) => new THREE.Vector2(x / 1000, -z / 1000)),
  );
  function surface(geometry: THREE.BufferGeometry, color: number, y: number, name: string) {
    const mesh = new THREE.Mesh(geometry.rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color }));
    mesh.position.y = y;
    mesh.name = name;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  surface(new THREE.ExtrudeGeometry(polygon(plan.outline), { depth: .18, bevelEnabled: false }), 0x939fac, -.185, '基座');
  surface(new THREE.ShapeGeometry(polygon(plan.outline)), FLOOR_COLORS.living, -.003, '地面');
  for (const room of plan.rooms) {
    const fill = FLOOR_COLORS[room.tint ?? ''] ?? 0xf6eee3;
    surface(new THREE.ShapeGeometry(polygon(room.poly)), fill, 0, room.name);
  }

  if (walking) {
    const ceiling = new THREE.ShapeGeometry(polygon(plan.outline)).rotateX(-Math.PI / 2);
    const roof = new THREE.Mesh(ceiling, new THREE.MeshStandardMaterial({ color: 0xfffaf2, side: THREE.BackSide }));
    roof.position.y = WALL_HEIGHT;
    root.add(roof);
  }

  // 保留原始门洞。玻璃片仅画一层，顶沿和竖框在斜视、俯视时都可辨认。
  const base = parts();
  const rails = parts();
  const windows = plan.items.filter(item => ['windowFrame', 'bathWindow', 'blind'].includes(item.model));
  if (walking) {
    for (const item of windows) {
      const w = (item.width ?? 0) / 1000, h = (item.height ?? 1328) / 1000;
      if (w <= .03 || h <= .046) continue;
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(w - .03, h - .046),
        new THREE.MeshStandardMaterial({
          color: 0xbad6e8, roughness: .2, transparent: true, depthWrite: false,
          opacity: item.variant === 'frosted' ? .78 : .072,
        }));
      glass.position.set(item.x / 1000, item.base / 1000 + h / 2, item.z / 1000);
      glass.rotation.y = THREE.MathUtils.degToRad(item.yaw);
      glass.renderOrder = -1;
      glass.name = '窗玻璃';
      root.add(glass);
    }
    for (const item of plan.items) {
      if (item.model !== 'curtain' && item.model !== 'sheer') continue;
      const bottom = (item.base + (item.height ?? 2252)) / 1000 + .028;
      const span = (item.width ?? 2400) / 1000;
      const angle = THREE.MathUtils.degToRad(item.yaw);
      const fascia = Math.max(.02, WALL_HEIGHT - bottom);
      base.add(new THREE.BoxGeometry(span, fascia, .068).rotateY(angle),
        item.x / 1000, bottom + fascia / 2, item.z / 1000, 0xe2dbce);
      base.add(new THREE.BoxGeometry(span, .012, .047).rotateY(angle),
        item.x / 1000, bottom - .006, item.z / 1000, 0x736a63);
    }
  }
  for (const line of [...plan.walls, ...plan.doors]) {
    const door = !('kind' in line);
    const width = door ? .115 : wallThickness(line);
    const x = (line.x1 + line.x2) / 2000, z = (line.y1 + line.y2) / 2000;
    const dx = line.x2 - line.x1, dz = line.y2 - line.y1;
    const length = Math.hypot(dx, dz) / 1000;
    const yaw = -Math.atan2(dz, dx);
    // 漫游时墙面从踢脚线上沿开始，底座外凸 7 mm。避免整段墙脚与墙面共面争抢深度。
    const sill = new THREE.BoxGeometry(walking ? length : length + width, door ? .018 : .115,
      walking && !door ? width + .014 : width);
    base.add(sill.rotateY(yaw), x, door ? .009 : .0575, z, door ? OAK : 0xa3aec5);
    if (walking && length) {
      const height = WALL_HEIGHT - (door ? (line.height ?? 2120) / 1000 : .115);
      const geometry = !door && line.kind === 'exterior'
        ? exteriorWall(line, windows, length, width) : new THREE.BoxGeometry(length, height, width);
      const wall = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0xf6efe7 }));
      wall.position.set(x, WALL_HEIGHT - height / 2, z);
      wall.rotation.y = yaw;
      wall.receiveShadow = true;
      root.add(wall);
    }
    if (door || !length || walking) continue;
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(length, WALL_HEIGHT),
      new THREE.MeshStandardMaterial({
        color: 0xb9cfef, roughness: .52, transparent: true, opacity: .33,
        depthWrite: false, side: THREE.DoubleSide,
      }));
    pane.position.set(x, WALL_HEIGHT / 2, z);
    pane.rotation.y = yaw;
    pane.receiveShadow = true;
    pane.name = '玻璃墙';
    root.add(pane);
    const rail = new THREE.BoxGeometry(length + .035, .026, .039);
    rails.add(rail.rotateY(yaw), x, WALL_HEIGHT, z, 0xe1eaff);
    for (const side of [-1,1]) {
      rails.box(x + side * dx / 2000, .11, z + side * dz / 2000, .012, WALL_HEIGHT - .11, .012, 0x9aaac8);
    }
  }
  if (plan.walls.length || plan.doors.length) {
    const sill = new THREE.Mesh(base.build(), new THREE.MeshStandardMaterial({ vertexColors: true }));
    sill.name = '墙脚与门槛';
    sill.receiveShadow = true;
    root.add(sill);
  }
  if (plan.walls.length && !walking) {
    const edge = new THREE.Mesh(rails.build(), new THREE.MeshStandardMaterial({
      vertexColors: true, emissive: 0x354572, roughness: .57,
    }));
    edge.name = '墙沿';
    root.add(edge);
  }
  return root;
}

/** 分批构建网格，允许浏览器在加载时响应返回和切换页面；此时尚未创建 GPU 资源。 */
export async function makeApartment(plan: HomePlan, signal: AbortSignal) {
  const root = new THREE.Group();
  let started = performance.now();
  const objects = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>();
  for (const item of plan.items) {
    const { model, width, height, depth, variant } = item;
    const mesh = createModel({ model, width, height, depth, variant }, definitionFor(item, plan.items));
    mesh.rotation.y = THREE.MathUtils.degToRad(item.yaw);
    mesh.position.set(item.x / 1000, item.base / 1000, item.z / 1000);
    mesh.name = item.name ?? item.id;
    root.add(mesh);
    objects.set(item.id, mesh);
    if (performance.now() - started >= 12) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal.throwIfAborted();
      started = performance.now();
    }
  }
  return { root, objects };
}
