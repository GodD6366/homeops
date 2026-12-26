import * as THREE from 'three';

import { gameMouse } from '@/app/admin/smart-home/floorplan/game-mouse';
import { wallThickness } from '@/app/admin/smart-home/floorplan/models';
import { createAvatar } from '@/app/admin/smart-home/floorplan/avatar';
import { createWalkDoors, isPassage } from '@/app/admin/smart-home/floorplan/walk-doors';

import type { DoorInfo } from '@/app/admin/smart-home/floorplan/walk-doors';
import type { ModelMesh } from 'openhome-3d';
import type { HomePlan } from '@/app/server/smart-home/floorplan';

export type Interaction = 'operate' | 'details' | 'tap';

export interface WalkPose {
  x: number;
  z: number;
  yaw: number;
  room: string;
  preview: boolean;
  following: boolean;
  target?: { id: string; distance: number; door?: DoorInfo };
}

function inside(poly: number[][], x: number, z: number) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [a, b] = poly[i], [c, d] = poly[j];
    if ((b > z) !== (d > z) && x < (c - a) * (z - b) / (d - b) + a) hit = !hit;
  }
  return hit;
}

/** 统一用米做碰撞，墙线两侧留出身体半径，门槛、地毯和吊柜不挡路。 */
export function walkSpace(plan: HomePlan, objects: Map<string, ModelMesh>) {
  const walls = plan.walls.map(w => {
    const dx = (w.x2 - w.x1) / 1000, dz = (w.y2 - w.y1) / 1000;
    return { x: w.x1 / 1000, z: w.y1 / 1000, dx, dz, halfWidth: wallThickness(w) / 2, lengthSq: dx * dx + dz * dz || 1 };
  });
  const boxes = plan.items.flatMap(item => {
    // 浴帘已收在一侧，不能用顶杆和低挡水条的整体包围盒封住淋浴区。
    if (isPassage(item) || ['portal', 'curtain', 'sheer', 'showerRail'].includes(item.model)) return [];
    const mesh = objects.get(item.id)!;
    const box = new THREE.Box3().setFromObject(mesh);
    if (item.model === 'shower') {
      // 花洒、地漏与混水阀共用网格，只把身高范围内的管件计入碰撞。
      const vertices = mesh.geometry.getAttribute('position');
      const point = new THREE.Vector3();
      box.makeEmpty();
      for (let i = 0; i < vertices.count; i++) {
        point.fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld);
        if (point.y > .12 && point.y < 1.1) box.expandByPoint(point);
      }
    }
    return box.min.y < 1.1 && box.max.y > .12 ? [box] : [];
  });
  function free(x: number, z: number, radius = .135, eye = 0) {
    if (!inside(plan.outline, x * 1000, z * 1000)) return false;
    for (const w of walls) {
      const a = x - w.x, b = z - w.z;
      const t = THREE.MathUtils.clamp((a * w.dx + b * w.dz) / w.lengthSq, 0, 1);
      if ((a - w.dx * t) ** 2 + (b - w.dz * t) ** 2 < (radius + w.halfWidth) ** 2) return false;
    }
    for (const { min, max } of boxes) {
      if (max.y > eye && x > min.x - radius && x < max.x + radius && z > min.z - radius && z < max.z + radius) return false;
    }
    return true;
  }
  const room = plan.rooms.find(r => r.name.includes('客厅'));
  const center = room ? new THREE.Box2().setFromPoints(room.poly.map(([x,z]) => new THREE.Vector2(x,z)))
    .getCenter(new THREE.Vector2()) : new THREE.Vector2(plan.widthMm / 2, plan.heightMm / 2);
  // 选最靠近客厅中心的空地，优先留下转身空间。
  let spawn: { x: number; z: number } | undefined;
  let best = Infinity;
  const step = Math.max(.1, plan.widthMm / 250000, plan.heightMm / 250000);
  for (let x = step; x < plan.widthMm / 1000; x += step) {
    for (let z = step; z < plan.heightMm / 1000; z += step) {
      let score = Math.hypot(x - center.x / 1000, z - center.y / 1000);
      if (score >= best || !free(x, z)) continue;
      if (!free(x, z, .45)) score += 1;
      if (score < best) {
        best = score;
        spawn = { x, z };
      }
    }
  }
  return { free, spawn };
}

const KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyE', 'KeyF', 'KeyV', 'Space']);

/** 漫游共用原场景，只在输入或走动时刷新透视相机与关节姿态。 */
export function createWalk(canvas: HTMLCanvasElement, scene: THREE.Scene, plan: HomePlan,
  objects: Map<string, ModelMesh>, paint: () => void, aim: () => { id: string; point: THREE.Vector3 } | undefined) {
  const { free: clear, spawn } = walkSpace(plan, objects);
  if (!spawn) return;
  const roomAt = (x: number, z: number) => plan.rooms.find(r => inside(r.poly, x * 1000, z * 1000));
  const doors = createWalkDoors(plan, roomAt);
  const free = (x: number, z: number, radius = .135, eye = 0) =>
    clear(x, z, radius, eye) && !doors.blocks(x, z, radius);
  const camera = new THREE.PerspectiveCamera(72, 1, .025, 60);
  const avatar = createAvatar();
  const previewScene = new THREE.Scene();
  const key = new THREE.DirectionalLight(0xfff8f0, 1.54);
  const rim = new THREE.DirectionalLight(0xffdeb7, 2.14);
  key.position.set(-3, 4, 5);
  rim.position.set(2, 3, -4);
  previewScene.add(key, rim, new THREE.HemisphereLight(0xfffaff, 0xffdfcf, 2.15));
  // 顶点透明度从脚下向外衰减，移动时无需为整套户型重新烘焙阴影。
  const footprint = new THREE.RingGeometry(0, .27, 48, 12);
  const colors = [];
  for (let i = 0; i < footprint.attributes.position.count; i++) {
    const r = Math.floor(i / 49) / 12;
    colors.push(1, 1, 1, .34 * (1 - r * r) ** 4);
  }
  footprint.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  const shadow = new THREE.Mesh(footprint, new THREE.MeshBasicMaterial({
    color: 0x402112, vertexColors: true, transparent: true, depthWrite: false,
  }));
  shadow.rotation.x = -Math.PI / 2;
  scene.add(avatar.root, shadow);
  const keys = new Set<string>();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let { x, z } = spawn;
  let yaw = Math.PI - .30, pitch = .045, following = false, paused = false;
  let preview = false, spin = .06, facing = yaw + Math.PI, waveStart = -10;
  let side = 0, forward = 0, stride = 0, moving = false, frame = 0, last = 0;
  let boom = 0, retreating = false, previousDraw = 0;
  let target: WalkPose['target'];
  let action: ((id: string, interaction: Interaction) => void) | undefined;
  let elevation = 0, velocity = 0;
  let listener: ((pose: WalkPose) => void) | undefined;
  let drag: { id: number; x: number; y: number } | undefined;

  function jump() {
    if (paused || preview || velocity || elevation) return;
    velocity = 2.9;
    schedule();
  }
  function draw() {
    const time = performance.now() / 1000;
    const wave = reduced.matches ? 0 : THREE.MathUtils.clamp(Math.min(
      (time - waveStart) * 4, (waveStart + 2.15 - time) * 4), 0, 1);
    if (preview || following) {
      avatar.pose(stride, moving && !elevation, wave, reduced.matches || (!moving && !preview && !wave) ? 0 : time,
        preview, elevation);
    }
    if (preview) {
      avatar.root.rotation.y = spin;
      paint();
      return;
    }
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    // 镜头遇障立即收近，障碍离开后缓慢拉远。距离和俯角连续过渡，避免在墙角反复跳视角。
    let clearance = 0;
    if (following) {
      for (let i = 1; i <= 70; i++) {
        const d = i * .02;
        if (!free(x + sin * d, z + cos * d, .08, .74 + d * .48)) break;
        clearance = d;
      }
    }
    const dt = Math.min(.05, time - previousDraw);
    previousDraw = time;
    boom = reduced.matches ? clearance : Math.min(clearance, boom + dt * 3.2);
    retreating = following && boom < clearance;
    const blend = THREE.MathUtils.smoothstep(boom, .18, .93);
    avatar.root.visible = following && boom > (avatar.root.visible ? .49 : .62);
    shadow.visible = avatar.root.visible;
    shadow.position.set(x, .024, z);
    shadow.material.opacity = 1 - elevation;
    avatar.root.position.set(x, .012 + elevation, z);
    avatar.root.rotation.y = facing;
    camera.position.set(x + sin * boom, .74 + boom * .52 + elevation, z + cos * boom);
    camera.rotation.set(pitch - blend * Math.atan2(.422, Math.max(.83, boom)), yaw, 0, 'YXZ');
    camera.updateMatrixWorld();
    paint();
    const room = roomAt(x, z)?.name ?? '过道';
    const hit = paused ? undefined : aim();
    target = hit && { id: hit.id, distance: hit.point.distanceTo(camera.position), door: doors.info(hit.id) };
    listener?.({ x, z, yaw, room, preview, following, target });
  }
  function tick(now: number) {
    frame = 0;
    if (preview || paused) {
      const elapsed = now / 1000 - waveStart;
      if (now - last > 1000 / 30 || reduced.matches || (!preview && elapsed >= 2.2)) {
        last = now;
        draw();
      }
      if (!reduced.matches && (preview || elapsed < 2.2)) frame = requestAnimationFrame(tick);
      return;
    }
    const dt = THREE.MathUtils.clamp((now - last) / 1000, 0, .05);
    last = now;
    // 位移按米计算，起跳后仍按地面投影检测墙和门，落地前不接受二次起跳。
    if (velocity || elevation) {
      elevation = Math.max(0, elevation + velocity * dt - 4.905 * dt * dt);
      velocity = elevation || dt === 0 ? velocity - 9.81 * dt : 0;
    }
    const doorMoving = doors.update(dt, x, z);
    const held = (code: string) => Number(keys.has(code));
    const turn = held('ArrowLeft') - held('ArrowRight');
    yaw += turn * dt * 2;
    const a = side + held('KeyD') - held('KeyA');
    const b = forward + held('KeyW') - held('KeyS') + held('ArrowUp') - held('ArrowDown');
    const step = dt * 1.45 / Math.max(1, Math.hypot(a, b));
    const dx = (a * Math.cos(yaw) - b * Math.sin(yaw)) * step;
    const dz = (-a * Math.sin(yaw) - b * Math.cos(yaw)) * step;
    const oldX = x, oldZ = z;
    if (dx && free(x + dx, z)) x += dx;
    if (dz && free(x, z + dz)) z += dz;
    const moved = Math.hypot(x - oldX, z - oldZ);
    stride += moved;
    moving = moved > .00001;
    if (moving || turn) {
      const heading = moving ? Math.atan2(x - oldX, z - oldZ) : yaw + Math.PI;
      const angle = heading - facing;
      facing += THREE.MathUtils.clamp(Math.atan2(Math.sin(angle), Math.cos(angle)), -dt * 14, dt * 14);
    }
    draw();
    if (turn || a || b || retreating || velocity || elevation || doorMoving) frame = requestAnimationFrame(tick);
  }
  function schedule() {
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function stop() {
    cancelAnimationFrame(frame);
    keys.clear();
    drag = undefined;
    moving = false;
    frame = side = forward = elevation = velocity = 0;
  }
  function interact(id = target?.id, interaction: Interaction = 'operate') {
    if (!id || paused || preview) return;
    const door = doors.info(id);
    if (door) {
      if (interaction === 'details') return;
      door.open = !door.open;
      door.blocked = false;
      schedule();
      return;
    }
    action?.(id, interaction);
  }
  function blur() {
    stop();
    waveStart = -10;
    draw();
  }
  function wave() {
    waveStart = performance.now() / 1000;
    schedule();
  }
  function viewModel(enabled: boolean) {
    if (preview === enabled) return;
    stop();
    preview = enabled;
    mouse.suspend(paused || preview);
    if (enabled) {
      spin = .06;
      previewScene.add(avatar.root, shadow);
      avatar.root.visible = shadow.visible = true;
      avatar.root.position.set(0, 0, 0);
      shadow.position.set(0, 0, 0);
      schedule();
    } else {
      scene.add(avatar.root, shadow);
      waveStart = -10;
      schedule();
    }
    resize(camera.aspect);
    if (enabled) listener?.({ x, z, yaw, room: '', preview, following });
  }
  function resize(aspect: number) {
    camera.aspect = aspect;
    camera.fov = preview ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.max(.652, .32 / aspect) / 2.5))
      : aspect < 1 ? 85 : 72;
    if (preview) {
      camera.position.set(0, .75, 2.5);
      camera.lookAt(0, .493, 0);
    }
    camera.updateProjectionMatrix();
    draw();
  }
  function toggle() {
    following = !following;
    draw();
    if (retreating) schedule();
  }
  function keydown(e: KeyboardEvent) {
    if (paused || preview || !KEYS.has(e.code) || e.metaKey || e.altKey || e.ctrlKey ||
      (e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable=true]'))) return;
    e.preventDefault();
    if (e.repeat) return;
    if (e.code === 'Space') return jump();
    if (e.code === 'KeyE' || e.code === 'KeyF') return interact(target?.id, e.code === 'KeyF' ? 'details' : 'operate');
    if (e.code === 'KeyV') return toggle();
    keys.add(e.code);
    schedule();
  }
  function keyup(e: KeyboardEvent) { keys.delete(e.code); }
  function down(e: PointerEvent) {
    if (paused || drag || e.button) return;
    if (!preview && e.pointerType === 'mouse' && (mouse.full || e.ctrlKey)) return;
    // 避免触摸点击再合成鼠标事件，重复执行准星操作。
    if (e.pointerType === 'touch' && mouse.full) e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }
  function look(dx: number, dy: number, scale: number) {
    yaw -= dx * scale;
    pitch = THREE.MathUtils.clamp(pitch - dy * scale, -1.5, 1.55);
    // 高频鼠标事件只累加角度，绘制与准星拾取每帧最多一次。
    schedule();
  }
  function mouseLook(e: MouseEvent) {
    // 嵌入式浏览器可能拒绝指针锁，铺满窗口时仍可直接用鼠标环顾。
    if (mouse.full && !paused && !preview && !drag && (mouse.locked() || e.target === canvas)) {
      look(e.movementX, e.movementY, .0026);
    }
  }
  function mouseButton(e: MouseEvent) {
    if (paused || preview || !mouse.full) return;
    if (e.button === 2 || (e.button === 0 && e.ctrlKey)) interact(target?.id, 'details');
    else if (e.button === 0) interact();
  }
  function move(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return;
    const scale = Math.PI / Math.max(340, Math.min(900, canvas.clientWidth));
    if (preview) {
      spin += (e.clientX - drag.x) * scale * 2;
      drag.x = e.clientX;
      draw();
      return;
    }
    look(e.clientX - drag.x, e.clientY - drag.y, scale);
    drag.x = e.clientX;
    drag.y = e.clientY;
  }
  function up(e: PointerEvent) { if (drag?.id === e.pointerId) drag = undefined; }
  const events = new AbortController();
  const { signal } = events;
  let leaveFull: (() => void) | undefined;
  const mouse = gameMouse(canvas, signal, () => leaveFull?.());
  document.addEventListener('mousemove', mouseLook, { signal });
  canvas.addEventListener('mousedown', mouseButton, { signal });
  canvas.addEventListener('contextmenu', event => event.preventDefault(), { signal });
  window.addEventListener('keydown', keydown, { signal });
  window.addEventListener('keyup', keyup, { signal });
  window.addEventListener('blur', blur, { signal });
  window.addEventListener('focus', schedule, { signal });
  canvas.addEventListener('pointerdown', down, { signal });
  canvas.addEventListener('pointermove', move, { signal });
  canvas.addEventListener('lostpointercapture', up, { signal });
  return {
    camera, toggle, interact, viewModel, wave, doors, jump,
    enterFull: mouse.enter,
    get isFull() { return mouse.full; },
    fullscreen(value: boolean, exit: () => void) {
      leaveFull = exit;
      mouse.setFull(value);
    },
    get hasPendingFrame() { return frame !== 0; },
    onAction(handler: NonNullable<typeof action>) {
      action = handler;
      return () => { action = undefined; };
    },
    // 第一人称隐藏的角色仅在镜中出现，镜头转动时面向视线方向。
    reflectPlayer(render: () => void) {
      if (avatar.root.visible) return render();
      const angle = avatar.root.rotation.y;
      avatar.root.visible = shadow.visible = true;
      avatar.root.rotation.y = yaw + Math.PI;
      avatar.pose(stride, moving && !elevation, 0, reduced.matches ? 0 : performance.now() / 1000, false, elevation);
      try {
        render();
      } finally {
        avatar.root.visible = shadow.visible = false;
        avatar.root.rotation.y = angle;
      }
    },
    get previewScene() { return preview ? previewScene : undefined; },
    subscribe(fn: (pose: WalkPose) => void) {
      listener = fn;
      draw();
      return () => { listener = undefined; };
    },
    stick(horizontal: number, vertical: number) {
      if (paused) return;
      side = horizontal;
      forward = vertical;
      schedule();
    },
    pause(value: boolean) {
      if (paused === value) return;
      paused = value;
      mouse.suspend(paused || preview);
      stop();
      if (paused && following) wave();
      else waveStart = -10;
      if (!paused) schedule();
    },
    resize,
    dispose() {
      events.abort();
      stop();
      avatar.root.removeFromParent();
      shadow.removeFromParent();
      doors.dispose();
      avatar.dispose();
      shadow.geometry.dispose();
      shadow.material.dispose();
    },
  };
}
