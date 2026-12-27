import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { createActivityLayer } from '@/app/admin/smart-home/floorplan/activity-layer';
import { component } from 'openhome-3d';
import { projectClients } from '@/app/admin/smart-home/floorplan/client-labels';
import { createExterior } from '@/app/admin/smart-home/floorplan/exterior';
import { createLighting } from '@/app/admin/smart-home/floorplan/lighting';
import { createMirror } from '@/app/admin/smart-home/floorplan/mirror';
import { createFurnitureLayer, inRoom, isCeiling, makeApartment, makeStructure, WALL_HEIGHT } from '@/app/admin/smart-home/floorplan/models';
import { projectNetwork } from '@/app/admin/smart-home/floorplan/network-labels';
import { createSceneBackdrop } from '@/app/admin/smart-home/floorplan/scene-backdrop';
import { createWalk } from '@/app/admin/smart-home/floorplan/walk';
import { isPassage } from '@/app/admin/smart-home/floorplan/walk-doors';
import { makeWiring } from '@/app/admin/smart-home/floorplan/wiring';

import type { ModelEffect } from 'openhome-3d';
import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import type { HomePlan, Survey } from '@/app/server/smart-home/floorplan';
import type { DevicePose } from '@/app/server/smart-home/placement';
import type { StageState } from '@/app/types/smart-home.type';

export { makeApartment };
export type PickDevice = (id: string, isRoute: boolean) => void;
type Apartment = Awaited<ReturnType<typeof makeApartment>>;

/** 给地面烘焙砖缝、踢脚线和家具底部的柔和接触阴影。 */
function finishFloor(mobile: boolean, plan: HomePlan, root: THREE.Group, objects: Apartment['objects']) {
  const canvas = document.createElement('canvas');
  canvas.width = mobile ? 1280 : 2048;
  canvas.height = Math.min(3072, Math.round(canvas.width * plan.heightMm / plan.widthMm));
  const ctx = canvas.getContext('2d')!;
  const sx = canvas.width * 1000 / plan.widthMm, sz = canvas.height * 1000 / plan.heightMm;
  ctx.scale(sx, sz);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, plan.widthMm / 1000, plan.heightMm / 1000);
  ctx.fillStyle = '#edeae7';
  for (let x = 0; x < plan.widthMm / 1000; x += .8) ctx.fillRect(x, 0, .006, plan.heightMm / 1000);
  for (let z = 0; z < plan.heightMm / 1000; z += .8) ctx.fillRect(0, z, plan.widthMm / 1000, .006);
  for (const room of plan.rooms) {
    if (room.tint !== 'bedroom' && room.tint !== 'wet') continue;
    ctx.save();
    ctx.beginPath();
    for (const [x, z] of room.poly) ctx.lineTo(x / 1000, z / 1000);
    ctx.closePath();
    ctx.clip();
    if (room.tint === 'bedroom') {
      const wood = ['#553324', '#63402d', '#593727', '#67422e', '#503124'];
      ctx.fillStyle = '#321f17';
      ctx.fillRect(0, 0, plan.widthMm / 1000, plan.heightMm / 1000);
      // 木纹在地板贴图里一次烘焙，切换视角或重建场景时保持同一走向和位置。
      ctx.lineWidth = .005;
      for (let row = 0; row * .166 < plan.heightMm / 1000; row++) {
        for (let col = -1; col * 1.23 < plan.widthMm / 1000; col++) {
          const x = col * 1.23 + row % 3 * .41, z = row * .166;
          ctx.fillStyle = wood[(row * 3 + col + 1) % wood.length];
          ctx.fillRect(x, z, 1.225, .161);
          for (let i = 1; i < 12; i++) {
            const phase = row * 7 + col * 13 + i * 2.3;
            const y = z + i * .013 + .003 * Math.sin(phase);
            const bend = .012 * Math.cos(phase);
            ctx.strokeStyle = i % 3 ? '#230e041c' : '#edb38112';
            ctx.beginPath();
            ctx.moveTo(x + .2 + .18 * Math.cos(phase), y);
            ctx.bezierCurveTo(x + .48, y + bend, x + .72, y - bend, x + 1 + .21 * Math.sin(phase), y);
            ctx.stroke();
          }
        }
      }
    } else {
      ctx.fillStyle = '#bfc3c3';
      ctx.fillRect(0, 0, plan.widthMm / 1000, plan.heightMm / 1000);
      ctx.fillStyle = '#fcfbf6';
      for (let x = 0; x < plan.widthMm / 1000; x += .38)
        for (let z = 0; z < plan.heightMm / 1000; z += .38) ctx.fillRect(x, z, .373, .373);
    }
    ctx.restore();
  }
  ctx.filter = mobile ? 'blur(7.5px)' : 'blur(12px)';
  ctx.fillStyle = 'rgba(48,34,30,.26)';
  for (const wall of plan.walls) {
    ctx.fillRect(Math.min(wall.x1, wall.x2) / 1000 - .116, Math.min(wall.y1, wall.y2) / 1000 - .116,
      Math.abs(wall.x2 - wall.x1) / 1000 + .232, Math.abs(wall.y2 - wall.y1) / 1000 + .232);
  }
  for (const mesh of objects.values()) {
    if (!mesh.visible) continue;
    const { min, max } = new THREE.Box3().setFromObject(mesh);
    if (min.y < .2) ctx.fillRect(min.x, min.z, max.x - min.x, max.z - min.z);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  for (const mesh of root.children) {
    if (!(mesh instanceof THREE.Mesh) || mesh.position.y > 0 || !(mesh.geometry instanceof THREE.ShapeGeometry)) continue;
    const { uv, position } = mesh.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      uv.setXY(i, position.getX(i) * 1000 / plan.widthMm, 1 - position.getZ(i) * 1000 / plan.heightMm);
    }
    mesh.material.map = map;
  }
  return map;
}

/** 静态场景按需绘制，HA 的刷新不会重新创建 WebGL 上下文。 */
export function createStage(canvas: HTMLCanvasElement, markers: HTMLElement, plan: HomePlan, apartment: Apartment, pick?: PickDevice) {
  const mobile = matchMedia('(any-pointer: coarse)').matches;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  const { root, objects } = apartment;
  const mirrors = plan.items.filter(item => item.model === 'fullMirror' ||
    (item.model === 'mirrorCabinet' && item.variant === 'halo')).map(item => ({
      id: item.id, reflection: createMirror(objects.get(item.id)!, item),
    }));
  const furniture = createFurnitureLayer(plan.items, objects);
  let walk: ReturnType<typeof createWalk>;
  let exterior: ReturnType<typeof createExterior> | undefined;
  let structure = new THREE.Group();
  let floor: THREE.CanvasTexture | undefined;
  let section: number | undefined;
  function clearStructure() {
    for (const mesh of structure.children) if (mesh instanceof THREE.Mesh) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    root.remove(structure);
    floor?.dispose();
  }
  function changeSection(index: number) {
    if (section === index) return;
    clearStructure();
    section = index;
    const preset = plan.zones[index];
    // 墙面特写让补光从相机侧照入，避免墙垛和吊顶遮住整排柜门。
    const front = preset?.itemIds && THREE.MathUtils.degToRad(preset.angle);
    if (walk) {
      // 低角度侧光分开柜体的立面、侧板和顶面，保留高处的漫反射补光。
      sun.position.set(width / 2 + 7, 7, depth / 2 - 5);
    } else {
      sun.position.set(width / 2 + (front == null ? -4 : 6 * Math.sin(front)), 11,
        depth / 2 + (front == null ? 3 : 6 * Math.cos(front)));
    }
    renderer.shadowMap.needsUpdate = true;
    let part = plan;
    if (preset?.walls) {
      // 局部视图只截取原墙段。外轮廓可用来保留凹角或开放式厨房的边界。
      const [l, t, r, b] = preset.bounds;
      const outline = preset.outline ?? [[l,t],[r,t],[r,b],[l,b]];
      const walls = plan.walls.filter((_, i) => preset.walls?.includes(i)).map(w => ({
        kind: w.kind, thickness: w.thickness,
        x1: THREE.MathUtils.clamp(w.x1, l, r),
        x2: THREE.MathUtils.clamp(w.x2, l, r),
        y1: THREE.MathUtils.clamp(w.y1, t, b), y2: THREE.MathUtils.clamp(w.y2, t, b),
      })).filter(w => w.x1 !== w.x2 || w.y1 !== w.y2);
      // 凹形区域最外侧的跨房间墙线只保留该区域所占的段。
      for (const wall of walls) {
        const vertical = wall.x1 === wall.x2 && (wall.x1 === l || wall.x1 === r);
        const horizontal = wall.y1 === wall.y2 && (wall.y1 === t || wall.y1 === b);
        if (!vertical && !horizontal) continue;
        const edge = vertical ? outline.filter(([x]) => x === wall.x1).map(([, z]) => z)
          : outline.filter(([, z]) => z === wall.y1).map(([x]) => x);
        if (edge.length < 2) continue;
        const axes = vertical ? ['y1', 'y2'] as const : ['x1', 'x2'] as const;
        for (const axis of axes) wall[axis] = THREE.MathUtils.clamp(wall[axis], Math.min(...edge), Math.max(...edge));
      }
      // 同一视角可包含多块独立地面，保留门槛两侧各自的铺装。
      const rooms = plan.rooms.filter(r => inRoom(preset, r.name) && ['bedroom', 'wet', 'tile'].includes(r.tint ?? ''));
      part = { ...plan, walls, outline, rooms, doors: [] };
    }
    structure = makeStructure(part, !!walk);
    root.add(structure);
    floor = finishFloor(mobile, part, structure, objects);
  }
  const scene = new THREE.Scene();
  let wiring: ReturnType<typeof makeWiring> | undefined;
  let measuring = false;
  let source: Survey | undefined;
  let activeLayers: MapLayers | undefined;
  const overlay = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, .01, 150);
  const controls = new OrbitControls(camera, canvas);
  controls.minZoom = .48;
  controls.maxZoom = 6;
  controls.maxPolarAngle = 1.43;
  controls.minPolarAngle = .001;
  controls.rotateSpeed = .69;
  controls.zoomSpeed = .85;
  controls.zoomToCursor = true;
  const width = plan.widthMm / 1000, depth = plan.heightMm / 1000;
  const sun = new THREE.DirectionalLight(0xfff5e4, 1.88);
  sun.target.position.set(width / 2, 0, depth / 2);
  sun.castShadow = true;
  const extent = Math.hypot(width, depth) / 2 + 1;
  Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: .1, far: 42 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.mapSize.setScalar(mobile ? 1024 : 2048);
  sun.shadow.normalBias = .009;
  sun.shadow.bias = -.00015;
  sun.shadow.radius = 3;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  const ambient = new THREE.HemisphereLight(0x869ce2, 0x756190, .95);
  sun.color.setHex(0x9fb6ff);
  sun.intensity = .77;
  scene.add(root, sun, sun.target, ambient);
  const lighting = createLighting(scene, plan);

  const items = new Map(plan.items.map(item => [item.id, item]));
  const byMesh = new Map([...objects].map(([id, mesh]) => [mesh.id, id]));
  const pins = Array.from(markers.querySelectorAll<HTMLButtonElement>('[data-marker]')).map(button => {
    const id = button.dataset.marker!;
    const mesh = objects.get(id)!;
    const bounds = new THREE.Box3().setFromObject(mesh);
    const point = bounds.getCenter(new THREE.Vector3());
    point.y = bounds.max.y + .038;
    const model = items.get(id)?.model;
    if (model === 'curtain' || model === 'sheer') {
      const span = (items.get(id)!.width ?? 600) / 2000;
      const end = model === 'curtain' ? 1 : -1;
      point.add(new THREE.Vector3(end * (span - .18), 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), mesh.rotation.y));
    }
    if (model === 'door') {
      point.y = 1.16;
      if (items.get(id)?.variant === 'lock') point.add(new THREE.Vector3(.33, 0, 0).applyQuaternion(mesh.quaternion));
    }
    if (model === 'oven') {
      bounds.getCenter(point);
      point.add(new THREE.Vector3(0, 0, .262).applyQuaternion(mesh.quaternion));
    }
    if (model === 'fridge') point.z = bounds.min.z;
    if (model === 'computer') point.x = bounds.min.x + .07;
    if (model === 'fridge') point.y = 1.67;
    if (model === 'vent') {
      point.y = (bounds.max.y + bounds.min.y) / 2;
      point.add(new THREE.Vector3(0, 0, (items.get(id)?.depth ?? 210) / 2000)
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(items.get(id)!.yaw)));
    }
    if (model === 'waterHeater') point.copy(mesh.localToWorld(new THREE.Vector3(0, .154, .12)));
    if (model === 'tv') point.y = 1.26;
    if (model === 'spot') {
      if (bounds.max.x - bounds.min.x > .2) point.x = bounds.max.x - .07;
      else point.z = bounds.min.z + .07;
    }
    return { id, button, point, item: items.get(id)! };
  });
  const clientPoints = new Map(pins.map(({ id, point }) => [id, point.clone()]));
  const overheadPins = pins.filter(({ item }) => isCeiling(item));
  let selected = '', hovered = '', zone = -1, hasCeiling = false;
  let pickedPoint: { id: string; point: THREE.Vector3 } | undefined;
  let states = new Map<string, StageState>();
  let effects = new Map<string, ModelEffect>();
  let drops = new Map<string, (number | undefined)[]>();
  let span = 1, height = 1;
  const pointer = new THREE.Vector2(), ray = new THREE.Raycaster();
  const projected = new THREE.Vector3();
  const screens = plan.items.filter(p => component(p.model).fade)
    .map(p => ({ item: p, mesh: objects.get(p.id)!, normal: new THREE.Vector3(0, 0, 1).applyAxisAngle(
      new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(p.yaw)) }));
  const direction = new THREE.Vector3();
  let viewWidth = 0, viewHeight = 0;
  function place(button: HTMLButtonElement, x: number, y: number, active: boolean) {
    button.style.left = x + 'px';
    button.style.top = y + 'px';
    button.style.setProperty('--offset', Math.max(90 - x, Math.min(0, viewWidth - x - 90)) + 'px');
    if (active) placeCard(x, y);
  }
  function placeCard(x: number, y: number) {
    const parent = markers.parentElement;
    if (!parent) return;
    parent.style.setProperty('--pin-x', x + 'px');
    parent.style.setProperty('--pin-y', y + 'px');
    const width = viewWidth;
    const leftHalf = x < width / 2;
    const fitsOutside = activeLayers?.hidePins && viewHeight > 540 && Math.min(x, width - x) > 406;
    parent.dataset.side = fitsOutside === leftHalf ? 'left' : 'right';
  }
  let handle: HTMLElement | undefined;
  // 编辑手柄跟随投影，方向取模型局部 +Z，保持与三维视角一致。
  function positionHandle() {
    if (!handle) return;
    const mesh = objects.get(selected);
    handle.hidden = !mesh?.visible;
    if (!mesh?.visible) return;
    const w = viewWidth / 2, h = viewHeight / 2;
    const center = mesh.position.clone().project(camera);
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion).add(mesh.position).project(camera);
    const angle = Math.atan2((center.y - front.y) * h, (front.x - center.x) * w);
    handle.style.left = (1 + center.x) * w + 'px';
    handle.style.top = (1 - center.y) * h + 'px';
    handle.style.setProperty('--angle', angle + 'rad');
  }
  let motionFrame = 0, settleTimer = 0;
  let shadowsDirty = false;
  let backdrop: ReturnType<typeof createSceneBackdrop> | undefined;
  // 只有独立的设备动效帧可复用底图。镜头、光照、选中或图层变化均重画。
  function paint(animationOnly = false) {
    if (handle) positionHandle();
    if (!animationOnly && !settleTimer && !walk?.previewScene) {
      for (const { reflection } of mirrors) reflection.render(renderer, scene, walk?.camera ?? camera, walk?.reflectPlayer);
    }
    if (!walk && !settleTimer && activity.animated && canvas.width * canvas.height <= 2_500_000) {
      if (!animationOnly || !backdrop) {
        backdrop ??= createSceneBackdrop(renderer);
        backdrop.capture(scene, camera, activity.root);
      }
      backdrop.draw(activity.root, camera);
    } else {
      if (backdrop && !settleTimer) {
        backdrop.dispose();
        backdrop = undefined;
      }
      renderer.render(walk?.previewScene ?? scene, walk?.camera ?? camera);
    }
    if (wiring?.root.visible) {
      // 在原相机下只清空深度，管路透过家具可见，保留户型材质和实时灯光。
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(overlay, camera);
      renderer.autoClear = true;
    }
  }
  const activity = createActivityLayer(scene, camera, () => {
    // 行走时由相机帧统一绘制设备特效，避免同一帧提交两次全屋渲染。
    // 空调等独立动效不需要每帧重绘静止的穿衣镜。
    if (!motionFrame && !settleTimer && !walk?.hasPendingFrame && !walk?.previewScene) paint(true);
  });
  function render() {
    direction.subVectors(camera.position, controls.target).normalize();
    const compact = activeLayers?.furniture !== 'full';
    for (const { item, mesh, normal } of screens) {
      // 视线前方的大件要透出后方设备，窄风口与门锁则保留可点击的实体轮廓。
      const keep = (item.model === 'glassDoor' && plan.zones[zone]?.itemIds?.includes(item.id)) ||
        (item.model === 'vent' && (compact || activeLayers?.hidePins)) ||
        (compact && item.model === 'door');
      const fade = !walk && !keep && direction.dot(normal) < -.035 && item.id !== selected;
      const mat = mesh.material;
      const sheer = !!walk && item.model === 'sheer';
      const transparent = fade || sheer;
      mat.opacity = sheer ? .39 : fade ? (item.model === 'tv' || (item.name && activeLayers?.hidePins) ? .35 : .12) : 1;
      if (mat.transparent !== transparent) {
        mat.transparent = transparent;
        mat.depthWrite = !transparent;
        mat.needsUpdate = true;
        mesh.castShadow = !transparent;
        for (const part of mesh.children) part.castShadow = !transparent;
        if (settleTimer) shadowsDirty = true;
        else renderer.shadowMap.needsUpdate = true;
      }
    }
    if (shadowsDirty && !settleTimer) {
      renderer.shadowMap.needsUpdate = true;
      shadowsDirty = false;
    }
    if (walk) {
      walk.resize(viewWidth / Math.max(1, viewHeight));
      return;
    }
    if (wiring?.root.visible) wiring.resize(viewWidth * camera.zoom / (camera.right - camera.left));
    camera.updateMatrixWorld();
    activity.project();
    paint();
    // 以设备顶部的投影为准，密集点位沿最近的空隙错开，避免手机上按钮相互覆盖。
    const placed: { x: number; y: number; extra: number }[] = [];
    const w = viewWidth, h = viewHeight;
    const layer = markers.dataset.layer;
    if (measuring || wiring?.root.visible) {
      const scale = w * camera.zoom / (camera.right - camera.left) / 1000;
      const sheet = markers.querySelector<SVGSVGElement>('[data-sheet]');
      if (sheet) {
        projected.set(0, 0, 0).project(camera);
        sheet.style.left = (1 + projected.x) * w / 2 + 'px';
        sheet.style.top = (1 - projected.y) * h / 2 + 'px';
        sheet.style.width = plan.widthMm * scale + 'px';
        sheet.style.height = plan.heightMm * scale + 'px';
        sheet.style.fontSize = Math.min(435, Math.max(185, 11.5 / scale)) + 'px';
      }
      for (const tag of markers.querySelectorAll<HTMLElement>('[data-anchor]')) {
        const [x, z, y = 0] = tag.dataset.anchor!.split(',').map(Number);
        projected.set(x / 1000, y / 1000, z / 1000).project(camera);
        tag.style.left = (1 + projected.x) * w / 2 + 'px';
        tag.style.top = (1 - projected.y) * h / 2 + 'px';
        tag.hidden = scale < .018;
      }
    }
    const badges = projectNetwork(markers, camera, plan.widthMm, activeLayers, source, place);
    projectClients(markers, camera, clientPoints, badges);
    if (layer === 'none') {
      // 隐藏时选中也不恢复按钮。卡片跟随点击处的三维坐标，搜索时使用设备锚点。
      for (const { id, button, point } of pins) {
        button.hidden = true;
        if (id !== selected) continue;
        projected.copy(pickedPoint?.id === id ? pickedPoint.point : point).project(camera);
        placeCard((projected.x + 1) * w / 2, (1 - projected.y) * h / 2);
      }
      return;
    }
    const spacing = layer === 'controls' ? 38 : w < 500 || h < 450 ? 26 : 33;
    const margin = Math.ceil(spacing / 2);
    // 矮屏底部工具条几乎占满一行，错开的点位不能落在按钮下方。
    const bottom = h - margin - (h <= 540 ? 54 : 0);
    const occupied = (x: number, y: number, extra: number) =>
      x < margin + extra || x > w - margin - extra || y < margin || y > bottom ||
      badges.some(b => Math.abs(b.x - x) < b.half + margin + extra && Math.abs(b.y - y) < 18 + margin) ||
      placed.some(p => {
        const dy = p.y - y;
        if (Math.abs(dy) >= spacing) return false;
        const dx = Math.max(0, Math.abs(p.x - x) - p.extra - extra);
        return dx * dx + dy * dy < (spacing - .1) ** 2;
      });
    // 先放较宽的温度标记，避免被相邻灯位挤到出风口上。
    for (const { id, button, point, item } of pins) {
      const active = id === selected;
      button.hidden = !active && (!inRoom(plan.zones[zone], item) ||
        (layer === 'controls' && button.dataset.control !== 'true'));
      if (button.hidden) continue;
      const extra = button.dataset.badge === 'true' ? 17 : 0;
      projected.copy(point);
      if (isCeiling(item) && !hasCeiling) projected.y = 1.12;
      if (activeLayers?.effects && effects.has(id) && ['purifier', 'humidifier', 'speaker'].includes(item.model))
        projected.y += item.model === 'speaker' ? .39 : .77;
      projected.project(camera);
      const x = (projected.x + 1) * w / 2, anchorY = (1 - projected.y) * h / 2;
      const y = extra ? Math.max(margin, anchorY - 22) : anchorY;
      if (!active && (x < 0 || x > w || anchorY < 0 || anchorY > h)) {
        button.hidden = true;
        continue;
      }
      const pt = new THREE.Vector2(x, y);
      if (occupied(x, y, extra)) {
        // 只在屏内寻找离原投影最近的空位，避免窄屏把书桌上的多个点位挤到画布外。
        search: for (let ring = 1; ring <= 5; ring++) {
          const radius = ring * spacing * .75;
          for (let step = 0; step < ring * 12; step++) {
            const angle = step * Math.PI / (6 * ring);
            const px = x + Math.sin(angle) * radius;
            const py = y + Math.cos(angle) * radius;
            if (!occupied(px, py, extra)) {
              pt.set(px, py);
              break search;
            }
          }
        }
      }
      placed.push({ x: pt.x, y: pt.y, extra });
      place(button, pt.x, pt.y, active);
    }
  }
  // 限制触屏设备的像素总量，尤其是高分屏平板。文字和按钮始终按原生尺寸布局。
  function sizeBuffer(moving: boolean) {
    const pixels = viewWidth * viewHeight;
    const budget = walk ? 1_800_000 : !mobile ? Infinity : moving ? 950_000 : 2_400_000;
    const ratio = Math.min(devicePixelRatio, walk ? 1.5 : mobile && moving ? 1.25 : 2,
      Math.sqrt(budget / pixels), 2800 / Math.max(viewWidth, viewHeight));
    if (renderer.getPixelRatio() !== ratio || canvas.width !== Math.floor(viewWidth * ratio) ||
        canvas.height !== Math.floor(viewHeight * ratio)) {
      renderer.setDrawingBufferSize(viewWidth, viewHeight, ratio);
    }
  }
  function cancelMotion() {
    cancelAnimationFrame(motionFrame);
    clearTimeout(settleTimer);
    motionFrame = settleTimer = 0;
  }
  // 双指操作会在一帧内多次改变相机。合并为一次投影，松手后再更新镜像与精细阴影。
  function changeCamera() {
    if (motionFrame || walk) return;
    motionFrame = requestAnimationFrame(() => {
      motionFrame = 0;
      if (!settleTimer) sizeBuffer(true);
      clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = 0;
        sizeBuffer(false);
        render();
      }, 150);
      render();
    });
  }
  function resize() {
    cancelMotion();
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    const aspect = w / h;
    // 正投影需在四条尺寸链之外给触控工具留白。放大后标注和墙线共享相机。
    const inset = h < 540 ? 100 : 152;
    const viewport = measuring ? .5 * Math.max((span + 3.5) / aspect,
      (height + 3.25) * h / Math.max(h * .55, h - inset)) :
      zone >= 0 ? .5 * Math.max(span / aspect * 1.09, height * h / Math.max(h * .65, h - inset)) :
      Math.max(span / aspect, height) * (h < 520 ? .595 : .556);
    camera.left = -viewport * aspect;
    camera.right = -camera.left;
    camera.top = viewport;
    camera.bottom = -viewport;
    camera.updateProjectionMatrix();
    viewWidth = w;
    viewHeight = h;
    sizeBuffer(false);
    render();
  }
  function tint(id: string) {
    const mesh = objects.get(id);
    if (!mesh) return;
    const state = states.get(id);
    const item = items.get(id)!;
    const lit = isCeiling(item) && state?.domain === 'light' && state.state === 'on';
    // 嵌灯用顶点色调制亮度，让白色灯芯亮起，同时保留黑色防眩圈。
    const recessed = item.model === 'spot' && item.variant === 'recessed';
    if (recessed) mesh.material.color.setScalar(lit ? 3 : .65);
    mesh.material.emissive.setHex(id === selected ? 0x14497b : id === hovered ? 0x256070 : lit && !recessed ? 0xffeac2 : 0);
  }
  function layers() {
    hovered = '';
    lighting.sync(states, plan.zones[zone], !!walk);
    for (const { id, reflection } of mirrors) reflection.setLight(states.get(id)?.state === 'on');
    for (const [id, mesh] of objects) {
      const item = items.get(id)!;
      const inView = inRoom(plan.zones[zone], item);
      mesh.visible = inView && !(walk && isPassage(item)) && ((isCeiling(item) ? hasCeiling : furniture.visible.has(id)) || id === selected);
      activity.sync(item, mesh, mesh.visible && activeLayers?.effects ? effects.get(id) : undefined);
      const state = states.get(id);
      const position = state?.details.current_position;
      const opening = state?.domain !== 'cover' ? undefined : typeof position === 'number' ? position :
        state.state === 'open' ? 100 : state.state === 'closed' ? 0 : undefined;
      component(item.model).sync?.(mesh, {
        powered: state?.state === 'on',
        temperature: typeof state?.details.current_temperature === 'number' ? state.details.current_temperature : undefined,
        humidity: typeof state?.details.current_humidity === 'number' ? state.details.current_humidity : undefined,
        selected: id === selected, simplified: activeLayers?.furniture !== 'full', opening, drops: drops.get(id),
      });
      tint(id);
    }
    renderer.shadowMap.needsUpdate = true;
  }
  let saved: { position: THREE.Vector3; target: THREE.Vector3; zoom: number; span: number;
    height: number; zone: number; top: boolean } | undefined;
  let top = false;
  /** 投影房间角点和家具边界后取景，横屏和窄屏都能看到完整区域。 */
  function focus(index: number, overhead: boolean, dimensions = false) {
    const restore = measuring && !dimensions ? saved : undefined;
    if (!measuring && dimensions && section !== undefined) {
      saved = { position: camera.position.clone(), target: controls.target.clone(), zoom: camera.zoom,
        span, height, zone, top };
    }
    if (!dimensions) saved = undefined;
    measuring = dimensions;
    zone = index;
    top = overhead;
    controls.enableRotate = !top;
    controls.mouseButtons.LEFT = controls.enableRotate ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    controls.touches.ONE = controls.enableRotate ? THREE.TOUCH.ROTATE : THREE.TOUCH.PAN;
    layers();
    changeSection(zone);
    if (restore && restore.zone === zone && restore.top === top) {
      camera.position.copy(restore.position);
      camera.zoom = restore.zoom;
      controls.target.copy(restore.target);
      span = restore.span;
      height = restore.height;
      controls.update();
      resize();
      return;
    }
    const preset = plan.zones[zone];
    const [x0, z0, x1, z1] = preset?.bounds.map(v => v / 1000) ?? [0, 0, width, depth];
    const eye = new THREE.Vector3().setFromSphericalCoords(1,
      top ? .001 : THREE.MathUtils.degToRad(preset?.tilt ?? 50),
      top ? 0 : THREE.MathUtils.degToRad(preset?.angle ?? 34));
    const right = new THREE.Vector3().crossVectors(camera.up, eye).normalize();
    const up = new THREE.Vector3().crossVectors(eye, right);
    const frame = new THREE.Box2();
    function include(x: number, y: number, z: number) {
      const v = new THREE.Vector3(x, y, z);
      frame.expandByPoint(new THREE.Vector2(v.dot(right), v.dot(up)));
    }
    const outline = preset?.outline ?? (!preset ? plan.outline : undefined);
    if (outline) {
      for (const [x,z] of outline) for (const y of [-.175, WALL_HEIGHT]) include(x / 1000, y, z / 1000);
    } else {
      for (const x of [x0,x1]) for (const z of [z0,z1]) for (const y of [-.175, WALL_HEIGHT]) include(x, y, z);
    }
    for (const mesh of objects.values()) {
      if (!mesh.visible) continue;
      const { min, max } = new THREE.Box3().setFromObject(mesh);
      for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) include(x, max.y, z);
    }
    span = frame.max.x - frame.min.x;
    height = frame.max.y - frame.min.y;
    const center = frame.getCenter(new THREE.Vector2());
    const target = controls.target.set((x0 + x1) / 2, .62, (z0 + z1) / 2);
    target.addScaledVector(right, center.x - target.dot(right)).addScaledVector(up, center.y - target.dot(up));
    camera.position.copy(target).addScaledVector(eye, 26);
    camera.zoom = 1;
    controls.update();
    resize();
  }
  /** 玻璃墙不挡点击。半透明的背面优先让出后方设备，后方为空时仍能点到自身。 */
  function modelAt(x: number, y: number) {
    pointer.set(x, y);
    ray.setFromCamera(pointer, walk?.camera ?? camera);
    ray.far = walk ? 5 : Infinity;
    let faded: { id: string; point: THREE.Vector3 } | undefined;
    for (const { object, point } of ray.intersectObjects(root.children.filter(child => child.visible), true)) {
      if (!object.visible || !object.parent?.visible || !(object instanceof THREE.Mesh)) continue;
      const door = walk?.doors.byMesh.get(object.id);
      if (door) return { id: door, point };
      const id = byMesh.get(object.id) ?? byMesh.get(object.parent.id);
      const device = id && items.get(id)?.name ? { id, point } : undefined;
      if (!object.material.transparent) return device ?? faded;
      faded ??= device;
    }
    return faded;
  }
  function hit(e: MouseEvent, tap = false) {
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) * 2 / rect.width - 1, y = 1 - (e.clientY - rect.top) * 2 / rect.height;
    let device = modelAt(x, y);
    // 高处摄像头紧挨管路端点，直接点镜头时不让选线的容差抢走点击。
    if (device && items.get(device.id)?.model === 'camera') return { ...device, isRoute: false } as const;
    if (wiring?.root.visible) {
      const id = wiring.hit(e.clientX - rect.left, e.clientY - rect.top, camera,
        rect.width, rect.height, e instanceof PointerEvent && e.pointerType === 'touch' ? 13 : 8);
      if (id) return { id, isRoute: true } as const;
    }
    // 仅在手指点空时补查附近的真实表面，不给整片窗帘或灯组套透明点击框。
    if (!walk && !device && tap && e instanceof PointerEvent && e.pointerType === 'touch' && activeLayers?.hidePins) {
      for (let i = 0; i < 8 && !device; i++) {
        const angle = i * Math.PI / 4;
        device = modelAt(x + Math.cos(angle) * 14 / rect.width, y + Math.sin(angle) * 14 / rect.height);
      }
    }
    return device && { ...device, isRoute: false } as const;
  }
  function highlight(id: string) {
    if (hovered === id) return;
    const previous = hovered;
    hovered = id;
    tint(previous);
    tint(hovered);
    paint();
  }
  const leave = () => highlight('');
  let start: { x: number; y: number; pointer: number } | undefined;
  const cancelTap = () => { start = undefined; };
  const begin = (e: PointerEvent) => {
    leave();
    // 指针锁期间只按准星拾取。窗口模式下区分单击设备与拖动视角。
    start = (!walk || selected || e.pointerType !== 'mouse' ||
      (!e.ctrlKey && document.pointerLockElement !== canvas && !walk.isFull)) && e.isPrimary && !e.button ? { x: e.clientX, y: e.clientY, pointer: e.pointerId } : undefined;
  };
  const move = (e: PointerEvent) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 5) start = undefined;
    if (!walk && e.pointerType === 'mouse' && !e.buttons) {
      const target = hit(e);
      canvas.style.cursor = target ? 'pointer' : 'grab';
      highlight(activeLayers?.hidePins && target && !target.isRoute ? target.id : '');
    }
  };
  const end = (e: PointerEvent) => {
    if (!walk?.previewScene && start?.pointer === e.pointerId && Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 5) {
      const target = hit(e, true);
      if (walk && !selected) {
        start = undefined;
        if (target) walk.interact(target.id, e.pointerType === 'mouse' ? 'operate' : 'tap');
        return;
      }
      pickedPoint = target && !target.isRoute ? target : undefined;
      pick?.(pickedPoint?.id === selected ? '' : target?.id ?? '', !!target?.isRoute);
    }
    start = undefined;
  };
  const details = (e: MouseEvent) => {
    if (!walk || selected || walk.isFull || walk.previewScene) return;
    const target = hit(e);
    if (target) walk.interact(target.id, 'details');
  };
  if (pick) {
    canvas.addEventListener('contextmenu', details);
    canvas.addEventListener('pointercancel', cancelTap);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('pointerdown', begin);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', end);
  }
  controls.addEventListener('change', changeCamera);
  const observer = new ResizeObserver(() => {
    if (canvas.clientWidth !== viewWidth || canvas.clientHeight !== viewHeight) resize();
  });
  observer.observe(canvas);

  return {
    focus,
    // 编辑态预览位置与台面开孔，保存后由新户型重建碰撞、灯光与标记。
    editorHandle(element?: HTMLElement) {
      handle = element;
      positionHandle();
    },
    previewPlacement(id: string, pose: DevicePose) {
      const mesh = objects.get(id);
      if (!mesh) return;
      mesh.position.set(pose.x / 1000, pose.base / 1000, pose.z / 1000);
      mesh.rotation.y = THREE.MathUtils.degToRad(pose.yaw);
      furniture.previewMount(id, pose);
      screens.find(s => s.item.id === id)?.normal.set(0, 0, 1).applyQuaternion(mesh.quaternion);
      renderer.shadowMap.needsUpdate = true;
      render();
    },
    deviceAt(e: PointerEvent) { return hit(e)?.id; },
    // 按同一水平面反投影拖动前后的鼠标位置，避免高处挂件跳到地面。
    groundPoint(e: PointerEvent) {
      const rect = canvas.getBoundingClientRect();
      pointer.set((e.clientX - rect.left) * 2 / rect.width - 1, 1 - (e.clientY - rect.top) * 2 / rect.height);
      ray.setFromCamera(pointer, camera);
      return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
    },
    get walk() { return walk; },
    setWalking(enabled: boolean) {
      if (!!walk === enabled) return;
      if (enabled) {
        furniture.apply('full');
        walk = createWalk(canvas, scene, plan, objects, () => {
          paint();
          if (walk && !walk.previewScene) activity.project(walk.camera);
        }, () => modelAt(0, 0));
        if (!walk) {
          furniture.apply(activeLayers?.furniture ?? 'full');
          return;
        }
        root.add(walk.doors.root);
        exterior = createExterior(plan);
        scene.add(exterior.root);
      } else {
        exterior?.dispose();
        exterior = undefined;
        walk?.dispose();
        walk = undefined;
      }
      controls.enabled = !enabled;
      // 优先绘制近处的墙体和家具，提前剔除被它们遮住的像素。
      renderer.setOpaqueSort(enabled ? (a, b) =>
        a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || a.z - b.z || a.id - b.id : null);
      canvas.style.cursor = 'grab';
      pickedPoint = undefined;
      section = undefined;
    },
    projectNetwork(reveal: boolean) {
      render();
      // 只在点选时找回视野外的目标，后台刷新不会打断手动缩放。
      if (!reveal) return;
      const active = markers.querySelector<HTMLButtonElement>('[data-client][aria-pressed=true]');
      const clipped = active ? active.hidden : markers.querySelector('[data-client][hidden]');
      if (clipped || markers.querySelector('[data-network][aria-expanded=true][hidden]')) {
        focus(zone, top, measuring);
      }
    },
    zoom(factor: number) {
      camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
      camera.updateProjectionMatrix();
      render();
    },
    update(id: string, route: string, readings: { states: typeof states; drops: typeof drops; effects: typeof effects },
      day: boolean, view: MapLayers, survey?: Survey) {
      pins.sort((a, b) => Number(b.button.dataset.badge === 'true') - Number(a.button.dataset.badge === 'true'));
      const furnitureChanged = activeLayers?.furniture !== view.furniture;
      if (furnitureChanged) furniture.apply(view.furniture);
      activeLayers = view;
      const showLines = view.power || view.ethernet;
      if (source !== survey) {
        if (wiring) {
          overlay.remove(wiring.root);
          wiring.dispose();
          wiring = undefined;
        }
        source = survey;
      }
      if (showLines && !wiring && survey) {
        wiring = makeWiring(survey, plan);
        overlay.add(wiring.root);
      }
      if (wiring) {
        wiring.root.visible = showLines;
        wiring.update(view, route);
      }
      states = readings.states;
      drops = readings.drops;
      effects = readings.effects;
      selected = id;
      if (pickedPoint?.id !== selected) pickedPoint = undefined;
      hasCeiling = view.ceiling;
      for (const { id, point } of overheadPins) clientPoints.get(id)!.y = hasCeiling ? point.y : 1.12;
      ambient.color.setHex(day ? 0xf6f9ff : 0x869ce2);
      ambient.groundColor.setHex(day ? 0xffecdc : 0x756190);
      exterior?.setDay(day);
      ambient.intensity = day ? (walk ? 1.36 : 1.65) : .95;
      sun.color.setHex(day ? 0xfff5e4 : 0x9fb6ff);
      sun.intensity = day ? 1.52 : .77;
      // 首次取景或进出漫游时，紧接着的 focus 会按目标房间同步并绘制。
      if (section === undefined) return;
      layers();
      if (furnitureChanged) {
        section = undefined;
        changeSection(zone);
      }
      render();
    },
    dispose() {
      exterior?.dispose();
      walk?.dispose();
      observer.disconnect();
      canvas.removeEventListener('contextmenu', details);
      canvas.removeEventListener('pointercancel', cancelTap);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('pointerdown', begin);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', end);
      controls.removeEventListener('change', changeCamera);
      cancelMotion();
      backdrop?.dispose();
      controls.dispose();
      activity.dispose();
      for (const { reflection } of mirrors) reflection.dispose();
      furniture.dispose();
      wiring?.dispose();
      for (const mesh of root.children) if (mesh instanceof THREE.Mesh) {
        for (const part of mesh.children) if (part instanceof THREE.Mesh) part.geometry.dispose();
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      clearStructure();
      lighting.dispose();
      sun.shadow.dispose();
      renderer.dispose();
    },
  };
}
