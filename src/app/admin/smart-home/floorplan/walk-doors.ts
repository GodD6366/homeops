import * as THREE from 'three';

import { parts, SIGNS, FLUSH_DOOR_HEIGHT, flushDoor } from 'openhome-3d';
import { wallThickness } from '@/app/admin/smart-home/floorplan/models';

import type { HomePlan, Placement } from '@/app/server/smart-home/floorplan';

export function isPassage(item: Placement) {
  return item.model === 'glassDoor' || (item.model === 'door' && item.variant !== 'lock');
}

export interface DoorInfo {
  name: string;
  open: boolean;
  blocked: boolean;
  readonly status: string;
}

/** 门框留在门洞，门扇和两侧把手以同一条合页轴转动。所有尺寸用米。 */
function buildDoor(item: Placement, roomAt: (x: number, z: number) => HomePlan['rooms'][number] | undefined,
  material: THREE.Material, walls: HomePlan['walls']) {
  const glass = item.model === 'glassDoor';
  const width = (item.width ?? (glass ? 820 : 850)) / 1000;
  const x = item.x / 1000, z = item.z / 1000, yaw = THREE.MathUtils.degToRad(item.yaw);
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const front = roomAt(x + sin * .25, z + cos * .25);
  const flush = item.variant === 'flush';
  // 柜墙门的转轴在柜面，向后越过柜深才是门内房间。
  const reach = flush ? .6 : .25;
  const back = roomAt(x - sin * reach, z - cos * reach);
  const inward = front?.tint === (glass ? 'wet' : 'bedroom') ? 1 : -1;
  const room = inward === 1 ? front : back;
  let progress = 0;
  const info: DoorInfo = {
    name: (room?.name ?? item.zone) + (glass ? '玻璃门' : '房门'),
    open: false,
    blocked: false,
    get status() {
      if (this.blocked) return '请让开门扇';
      if (this.open) return progress === 1 ? '已打开' : '正在开门';
      return progress === 0 ? '已关闭' : '正在关门';
    },
  };
  const frame = parts(), leaf = parts();
  const thickness = glass ? .032 : .048;
  // 门洞起点可能是垂直侧墙的中心线。加宽合页侧门套，开到墙边时给把手留出空间。
  const hingeX = x + width * cos / 2, hingeZ = z - width * sin / 2;
  const probe = new THREE.Vector3(hingeX + inward * sin * .3, 0, hingeZ + inward * cos * .3);
  const sideWall = glass && walls.find(w => {
    const line = new THREE.Line3(
      new THREE.Vector3(w.x1 / 1000, 0, w.y1 / 1000),
      new THREE.Vector3(w.x2 / 1000, 0, w.y2 / 1000),
    );
    return line.closestPointToPoint(probe, true, new THREE.Vector3()).distanceTo(probe) < wallThickness(w) / 2;
  });
  const inset = sideWall ? wallThickness(sideWall) / 2 : 0;
  const opening = THREE.MathUtils.degToRad(sideWall ? 81 : 90);
  const span = flush ? flushDoor(frame.box, leaf.box, width, (item.height ?? FLUSH_DOOR_HEIGHT) / 1000) : width - .046 - inset;
  if (!flush) {
    const matte = glass && item.variant === 'matte';
    const trim = matte ? 0x202023 : glass ? 0x343139 : 0x533426;
    const finish = item.variant === 'oak' ? 0xcfa87f : 0x80503a;
    for (const side of SIGNS) {
      const extra = side === 1 ? inset : 0;
      frame.box(side * width / 2 - extra / 2, 0, 0, .05 + extra, 2.12, .148, trim, .004);
      if (glass) {
        leaf.box(side * (span / 2 - .018), .02, 0, .036, 2.054, .042, trim);
        leaf.box(0, side === 1 ? 2.036 : .02, 0, span, .038, .042, trim);
      } else {
        leaf.box(0, .14, side * .026, span - .19, 1.81, .008, finish, .004);
        leaf.box(0, .16, side * .032, span - .23, 1.77, .006, 0x6b422d, .003);
        leaf.box(0, .17, side * .037, span - .25, 1.75, .006, finish, .003);
      }
      const handle = -.5 * span + .082;
      leaf.box(handle, .91, side * .045, .054, .15, .032, trim, .007);
      leaf.box(handle + .05, 1.01, side * .068, .15, .022, .033, matte ? trim : 0xcbac79, .007);
    }
    frame.box(0, 2.076, 0, width, .048, .148, trim);
    leaf.box(0, .022, 0, span, 2.05, thickness, matte ? 0xc7c5bd : glass ? 0xcddcde : finish, .004);
  }
  const jamb = new THREE.Mesh(frame.build(), material);
  jamb.position.set(x, 0, z);
  jamb.rotation.y = yaw;
  const panel = new THREE.Mesh(leaf.build().translate(-span / 2, 0, 0), material);
  const pivot = (span - inset) / 2;
  panel.position.set(x + pivot * cos, 0, z - pivot * sin);
  panel.rotation.y = yaw;
  jamb.receiveShadow = panel.receiveShadow = true;

  // 碰撞和渲染共享实时门扇角度，门开到一半时也不能穿过。
  function intersects(px: number, pz: number, radius: number, angle = panel.rotation.y) {
    const dx = px - panel.position.x, dz = pz - panel.position.z;
    const t = THREE.MathUtils.clamp(dz * Math.sin(angle) - dx * Math.cos(angle), 0, span);
    return (dx + t * Math.cos(angle)) ** 2 + (dz - t * Math.sin(angle)) ** 2 < (radius + thickness / 2) ** 2;
  }
  function update(dt: number, px: number, pz: number) {
    const goal = info.open ? 1 : 0;
    if (progress === goal) return false;
    const next = THREE.MathUtils.clamp(progress + (info.open ? 1 : -1) * dt * 2.4, 0, 1);
    const angle = yaw + inward * opening * THREE.MathUtils.smoothstep(next, 0, 1);
    info.blocked = intersects(px, pz, .135, angle);
    if (info.blocked) return false;
    progress = next;
    panel.rotation.y = angle;
    return next !== goal;
  }
  return { info, jamb, panel, intersects, update };
}

/** 漫游中的室内门只维护本地状态，入户门锁始终由原来的设备模型处理。 */
export function createWalkDoors(plan: HomePlan, roomAt: Parameters<typeof buildDoor>[1]) {
  const root = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .65 });
  const byMesh = new Map<number, string>();
  const doors = new Map<string, ReturnType<typeof buildDoor>>();
  for (const item of plan.items.filter(isPassage)) {
    const door = buildDoor(item, roomAt, material, plan.walls);
    doors.set(item.id, door);
    root.add(door.jamb, door.panel);
    byMesh.set(door.jamb.id, item.id);
    byMesh.set(door.panel.id, item.id);
  }
  return {
    root, byMesh,
    info(id: string) { return doors.get(id)?.info; },
    blocks(x: number, z: number, radius: number) {
      for (const door of doors.values()) if (door.intersects(x, z, radius)) return true;
      return false;
    },
    update(dt: number, x: number, z: number) {
      let active = false;
      for (const door of doors.values()) if (door.update(dt, x, z)) active = true;
      return active;
    },
    dispose() {
      root.removeFromParent();
      for (const { jamb, panel } of doors.values()) {
        jamb.geometry.dispose();
        panel.geometry.dispose();
      }
      material.dispose();
    },
  };
}
