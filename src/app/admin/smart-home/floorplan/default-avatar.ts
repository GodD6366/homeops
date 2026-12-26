import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/** 默认漫游角色，局部单位为米。实例可以提供同一动作接口的自定义模型。 */
export function createAvatar() {
  const root = new THREE.Group();
  const white = new THREE.MeshStandardMaterial({ color: 0xeff5ff, roughness: .4 });
  const joint = new THREE.MeshStandardMaterial({ color: 0x283749, metalness: .4 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x101e33, roughness: .13 });
  const accent = new THREE.MeshStandardMaterial({ color: 0xf5a336 });
  const led = new THREE.MeshBasicMaterial({ color: 0x7beafe });

  function group(parent: THREE.Group, x: number, y: number) {
    const part = new THREE.Group();
    part.position.set(x, y, 0);
    parent.add(part);
    return part;
  }
  function shell(parent: THREE.Group, material: THREE.Material, width: number, height: number,
    depth: number, radius: number, x: number, y: number, z: number) {
    const mesh = new THREE.Mesh(new RoundedBoxGeometry(width, height, depth, 3, radius), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  }

  const body = group(root, 0, .31);
  shell(body, white, .29, .29, .23, .09, 0, .12, 0);
  shell(body, joint, .16, .09, .15, .03, 0, .27, 0);
  shell(body, accent, .09, .035, .015, .007, 0, .156, .116);
  const head = group(body, 0, .435);
  shell(head, white, .43, .325, .34, .13, 0, 0, 0);
  shell(head, glass, .378, .238, .145, .072, 0, 0, .113);
  const limbs = [-1, 1].map(side => {
    const eye = shell(head, led, .032, .065, .012, .006, side * .077, .006, .185);
    shell(head, accent, .055, .14, .137, .027, side * .209, -.01, 0);
    const arm = group(body, side * .175, .204);
    shell(arm, joint, .078, .18, .082, .035, 0, -.062, 0);
    shell(arm, white, .109, .146, .123, .052, 0, -.175, 0);
    const leg = group(body, side * .078, 0);
    shell(leg, joint, .085, .234, .09, .04, 0, -.099, 0);
    shell(leg, white, .116, .15, .132, .05, 0, -.17, 0);
    const foot = group(leg, 0, -.25);
    shell(foot, accent, .127, .085, .176, .037, 0, -.014, .023);
    return { side, arm, leg, foot, eye };
  });

  return {
    root,
    pose(distance: number, moving: boolean, wave: number, time: number, preview: boolean, elevation: number) {
      const phase = distance * Math.PI / .28;
      const swing = moving ? .53 * Math.sin(phase) : 0;
      body.position.y = .31 - .25 * (1 - Math.cos(swing));
      body.rotation.y = swing * .17;
      head.rotation.set(-wave * .13, preview ? .16 * Math.sin(time) : -body.rotation.y, wave * .2);
      for (const { side, arm, leg, foot, eye } of limbs) {
        const lift = moving ? Math.max(0, -side * Math.cos(phase)) * .066 : 0;
        leg.position.y = lift + .08 * elevation;
        leg.rotation.x = side * swing - elevation * .5;
        foot.rotation.x = -leg.rotation.x;
        const greet = side > 0 ? wave : 0;
        arm.rotation.set(-side * swing, 0, side * (.18 + elevation) + greet * (2.1 + .3 * Math.sin(time * 12)));
        eye.scale.y = 1 - .9 * Math.pow(Math.max(0, Math.sin(time * 1.65)), 150);
      }
    },
    dispose() {
      root.traverse(node => { if (node instanceof THREE.Mesh) node.geometry.dispose(); });
      for (const material of [white, joint, glass, accent, led]) material.dispose();
    },
  };
}
