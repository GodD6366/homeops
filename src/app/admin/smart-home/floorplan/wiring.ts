import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import { createModel } from 'openhome-3d';

import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import type { HomePlan, Survey } from '@/app/server/smart-home/floorplan';

const INK = { power: 0xff9557, ethernet: 0x2497d8 };
const CABLE_RADIUS = .003;
type Point = [number, number, number];
const world = ([x, z, h]: Point) => new THREE.Vector3(x / 1000, h / 1000, z / 1000);

/** 沿圆截面计算塑胶护套的明暗和高光，放大全屋时只调整直径，不移动线路中心。 */
function jacket(radius: THREE.IUniform<number>) {
  return new THREE.ShaderMaterial({
    uniforms: { radius, emphasis: { value: 0 }, nominal: { value: CABLE_RADIUS } },
    vertexShader: `
      uniform float radius, nominal, emphasis;
      varying vec3 vNormal;
      void main(){
        vNormal = normalMatrix * normal;
        float width = radius * (1.0 + 0.18 * max(0.0, emphasis));
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position + normal * (width - nominal), 1.0);
      }`,
    fragmentShader: `
      varying vec3 vNormal;
      uniform float emphasis;
      void main(){
        vec3 n = normalize(vNormal);
        vec3 l = normalize(vec3(-0.48, 0.78, 0.72));
        float facing = max(0.0,n.z);
        float lambert = max(0.0,dot(n,l));
        float shine = pow(max(0.0,dot(n,normalize(vec3(-0.25,0.35,1.0)))),18.0);
        vec3 col = mix(vec3(0.035,0.19,0.40),vec3(0.04,0.61,0.95),0.53*facing+0.47*lambert);
        col += vec3(0.42,0.34,0.20) * (0.78*shine+0.22*pow(facing,14.0));
        col = mix(col, vec3(0.12,0.24,0.35), 0.80*max(0.0,-emphasis));
        gl_FragColor = vec4(col+vec3(0.12,0.28,0.16)*max(emphasis,0.0),1.0);
      }`,
  });
}

/** 沿每段实际切线收圆，避免短线回折。拾取和渲染共用弧线。 */
function conduit(points: THREE.Vector3[], inferred: boolean, radius: number) {
  const parts: THREE.BufferGeometry[] = [];
  const path = new THREE.CurvePath<THREE.Vector3>();
  let from = points[0];
  for (let i = 1; i < points.length - 1; i++) {
    const corner = points[i], next = points[i + 1];
    const a = corner.distanceTo(from), b = corner.distanceTo(next);
    const r = Math.min(.17, a * .45, b * .45);
    if (!r) continue;
    const left = corner.clone().lerp(from, r / a), right = corner.clone().lerp(next, r / b);
    path.add(new THREE.LineCurve3(from, left));
    path.add(new THREE.QuadraticBezierCurve3(left, corner, right));
    from = right;
  }
  path.add(new THREE.LineCurve3(from, points[points.length - 1]));
  const length = path.getLength();
  if (inferred) {
    const count = Math.max(2, Math.ceil(length / .27));
    for (let i = 0; i < count; i++) {
      const segment = new THREE.LineCurve3(path.getPoint((i + .2) / count), path.getPoint((i + .8) / count));
      parts.push(new THREE.TubeGeometry(segment, 1, radius, 10));
    }
  } else {
    parts.push(new THREE.TubeGeometry(path, Math.max(8, Math.ceil(length * 28)), radius, 12));
  }
  return { parts, samples: path.getSpacedPoints(Math.max(4, Math.ceil(length * 12))) };
}

/** 管线只提供可叠加的几何体。墙和家具由主场景绘制。 */
export function makeWiring(survey: Survey, plan: HomePlan) {
  const root = new THREE.Group();
  const scale = survey === plan.survey ? 1 : .55;
  const items = new Map(plan.items.map(item => [item.id, item]));
  const radius = { value: CABLE_RADIUS };
  const plugs: THREE.Mesh[] = [];
  const light = new THREE.DirectionalLight(0xf4fbff, 2.1);
  light.position.set(3, 6, -4);
  root.add(light, new THREE.AmbientLight(0xffffff, 1.7));
  const groups = { power: new THREE.Group(), ethernet: new THREE.Group() };
  groups.power.name = '电线';
  groups.ethernet.name = '网线';
  root.add(groups.power, groups.ethernet);
  const sections = survey.routes.map(route => {
    const ethernet = route.kind === 'ethernet';
    const original = plan.survey?.routes.find(r => r.id === route.id) ?? route;
    const parts: THREE.BufferGeometry[] = [];
    const caps: THREE.BufferGeometry[] = [];
    const ends: THREE.Mesh[] = [];
    function plug(at: THREE.Vector3, from: THREE.Vector3, gland: boolean) {
      const mesh = createModel({ model: 'ethernetPlug', variant: gland ? 'gland' : undefined });
      mesh.geometry.translate(0, gland ? -.012 : -.041, 0);
      mesh.position.copy(at);
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), at.clone().sub(from).normalize());
      ends.push(mesh);
      plugs.push(mesh);
      groups.ethernet.add(mesh);
    }
    const paths = route.paths.map(path => {
      const points = path.points.map(world);
      if (ethernet) {
        const first = points[0], next = points[1], last = points[points.length - 1];
        const panel = survey.panels.find(p => first.equals(world(p.at)));
        const cover = panel?.itemId && items.get(panel.itemId);
        if (cover && cover.height && cover.width) {
          // 在盖板上下沿分开进出线，各支线对齐各自第一段竖管。
          const edge = first.y + Math.sign(next.y - first.y) * cover.height / 2000;
          if (Math.hypot(next.x - first.x, next.z - first.z) < cover.width / 2000 &&
              Math.abs(next.y - first.y) > cover.height / 2000) {
            first.set(next.x, edge, next.z);
            plug(first, next, true);
          }
        }
        // 裁切边界、推测段的接缝和地面管束分叉处均不生成假接头。
        const matches = (point: Point) => last.distanceToSquared(world(point)) < 1e-10;
        if (last.y > .22 && original.paths.some(p => matches(p.points.at(-1)!)) &&
            !original.paths.some(p => matches(p.points[0]))) {
          plug(last, points[points.length - 2], false);
        }
      }
      const tube = conduit(points, !!path.inferred, ethernet ? CABLE_RADIUS : .035 * scale);
      parts.push(...tube.parts);
      if (ethernet) return tube.samples;
      // 下地后再向上接到底盒的端点，俯视时仍应有可见标记。
      for (const p of [points[0], points[points.length - 1]]) {
        if (p.y < .22 || p.y > 2.38 || survey.panels.some(panel => p.equals(world(panel.at)))) continue;
        parts.push(new THREE.SphereGeometry(.093 * scale, 12, 8).translate(p.x, p.y, p.z));
        caps.push(new THREE.SphereGeometry(.054 * scale, 10, 6).translate(p.x, p.y, p.z));
      }
      return tube.samples;
    });
    const line = new THREE.Mesh(mergeGeometries(parts), ethernet ? jacket(radius) : new THREE.MeshBasicMaterial({ color: INK.power }));
    line.name = route.name;
    if (!ethernet) {
      line.add(new THREE.Mesh(line.geometry, new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: { stroke: { value: .017 * scale } },
        vertexShader: 'uniform float stroke; void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position+normal*stroke,1.0);}',
        fragmentShader: 'void main(){gl_FragColor=vec4(0.028,0.070,0.135,1.0);}',
      })));
    }
    const dots = caps.length ? new THREE.Mesh(mergeGeometries(caps),
      new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true })) : null;
    if (dots) {
      dots.renderOrder = 3;
      line.add(dots);
    }
    groups[route.kind].add(line);
    return { route, line, paths, dots, ends };
  });
  for (const panel of survey.panels) {
    const cover = panel.itemId && items.get(panel.itemId);
    if (cover && cover.width && cover.height) {
      // 模型已提供盖板。透视图只描出嵌墙边框，保留柜子与盖板之间的遮挡关系。
      const w = cover.width / 1000, h = cover.height / 1000;
      const lip = Math.min(.014, w / 5, h / 5);
      const frame = new THREE.Shape();
      frame.moveTo(-w / 2, -h / 2);
      frame.lineTo(-w / 2, h / 2);
      frame.lineTo(w / 2, h / 2);
      frame.lineTo(w / 2, -h / 2);
      frame.closePath();
      const hole = new THREE.Path();
      const x = w / 2 - lip, y = h / 2 - lip;
      hole.moveTo(-x, -y);
      hole.lineTo(x, -y);
      hole.lineTo(x, y);
      hole.lineTo(-x, y);
      hole.closePath();
      frame.holes.push(hole);
      const geometry = new THREE.ExtrudeGeometry(frame, { depth: .05, bevelEnabled: false }).translate(0, 0, -.025);
      const box = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: INK[panel.kind], roughness: .45 }));
      box.position.copy(world(panel.at));
      box.rotation.y = THREE.MathUtils.degToRad(cover.yaw);
      box.name = panel.name;
      box.add(new THREE.Mesh(new THREE.PlaneGeometry(2 * x, 2 * y), new THREE.MeshBasicMaterial({
        color: 0x142844, transparent: true, opacity: .44, side: THREE.DoubleSide,
      })));
      groups[panel.kind].add(box);
      continue;
    }
    const box = new THREE.Mesh(new THREE.BoxGeometry(.51, .49, .21), new THREE.MeshBasicMaterial({ color: INK[panel.kind] }));
    box.position.copy(world(panel.at));
    box.name = panel.name;
    const face = new THREE.Mesh(new THREE.BoxGeometry(.435, .415, .22), new THREE.MeshBasicMaterial({ color: 0x142844 }));
    box.add(face);
    groups[panel.kind].add(box);
  }
  const a = new THREE.Vector2(), b = new THREE.Vector2(), v = new THREE.Vector3();
  return {
    root,
    /** 远景保留约三像素的线宽，特写还原护套和接头比例。 */
    resize(pixelsPerMeter: number) {
      const next = THREE.MathUtils.clamp(1.65 / pixelsPerMeter, .006, .034);
      if (next === radius.value) return;
      radius.value = next;
      for (const plug of plugs) plug.scale.setScalar(Math.min(7, next / CABLE_RADIUS));
    },
    update(drawing: MapLayers, id: string) {
      groups.power.visible = drawing.power;
      groups.ethernet.visible = drawing.ethernet;
      for (const { route, line, dots, ends } of sections) {
        if (line.material instanceof THREE.ShaderMaterial) {
          line.material.uniforms.emphasis.value = !id ? 0 : id === route.id ? 1 : -1;
          for (const plug of ends) plug.visible = !id || id === route.id;
          continue;
        }
        if (dots) dots.visible = !id || id === route.id;
        const color = line.material.color.setHex(INK[route.kind]);
        if (id && id !== route.id) color.lerp(new THREE.Color(0x203454), .84);
        if (id === route.id) color.lerp(new THREE.Color(0xffffff), .36);
      }
    },
    /** 以投影线段到触点的距离判定，手机上不要求点中两像素宽的几何体。 */
    hit(x: number, y: number, camera: THREE.Camera, w: number, h: number, tolerance: number) {
      let distance = tolerance, id = '';
      for (const { route, paths } of sections) {
        if (!groups[route.kind].visible) continue;
        for (const points of paths) {
          for (let i = 0; i < points.length; i++) {
            v.copy(points[i]).project(camera);
            b.set((1 + v.x) * w / 2, (1 - v.y) * h / 2);
            if (i) {
              const dx = b.x - a.x, dy = b.y - a.y;
              const t = THREE.MathUtils.clamp(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
              const d = Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
              if (d < distance) {
                distance = d;
                id = route.id;
              }
            }
            a.copy(b);
          }
        }
      }
      return id;
    },
    dispose() {
      root.traverse(child => {
        if (!(child instanceof THREE.Mesh)) return;
        child.geometry.dispose();
        child.material.dispose();
      });
    },
  };
}
