import * as THREE from 'three';

import { bathOutline, haloGlass, MIRROR_SIZE, mirrorGlass } from 'openhome-3d';

import type { ModelMesh, ModelSpec } from 'openhome-3d';

/** 圆角镜背的光晕用到外边缘的距离衰减，不给全屋增加逐像素光源。 */
function backlight(width: number, height: number, radius: number) {
  const material = new THREE.ShaderMaterial({
    uniforms: { size: { value: new THREE.Vector2(width, height) }, radius: { value: radius } },
    vertexShader: `
      varying vec2 point;
      void main() {
        point = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: `
      uniform vec2 size;
      uniform float radius;
      varying vec2 point;
      void main() {
        vec2 p = abs(point) - size * .5 + radius;
        float d = max(0., length(max(p, 0.)) - radius);
        gl_FragColor = vec4(1., .985, .84, exp(-d * 33.) * (1. - smoothstep(.08, .14, d)));
        #include <colorspace_fragment>
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(width + .28, height + .28), material);
  halo.raycast = () => {};
  return halo;
}

/** 用镜框作为离轴视锥的近裁面，只渲染玻璃内能看到的区域。 */
export function createMirror(frame: ModelMesh, spec: ModelSpec) {
  const bath = spec.model === 'mirrorCabinet';
  const w = (spec.width ?? (bath ? 840 : MIRROR_SIZE.width)) / 1000;
  const h = (spec.height ?? (bath ? 880 : MIRROR_SIZE.height)) / 1000;
  const d = (spec.depth ?? (bath ? 150 : MIRROR_SIZE.depth)) / 1000;
  const glass = bath ? haloGlass(w, h, d) : mirrorGlass(w, h, d);
  const { width, height, y, z } = glass;
  const mobile = matchMedia('(pointer: coarse)').matches;
  const pixels = (mobile ? 1024 : 1536) * (bath ? .625 : 1) / Math.max(width, height);
  const target = new THREE.WebGLRenderTarget(Math.round(pixels * width), Math.round(pixels * height), { samples: 2 });
  const radius = 'radius' in glass && typeof glass.radius === 'number' ? glass.radius : 0;
  const halo = radius ? backlight(width, height, radius) : undefined;
  let lit = false;
  if (halo) {
    halo.position.set(0, y, -d / 2 + .003);
    frame.add(halo);
  }
  const geometry = radius ? new THREE.ShapeGeometry(bathOutline(width, height, radius)) : new THREE.PlaneGeometry(width, height);
  if (radius) {
    const { uv, position } = geometry.attributes;
    for (let i = 0; i < position.count; i++) uv.setXY(i, .5 + position.getX(i) / width, .5 + position.getY(i) / height);
  }
  // 虚拟相机朝局部 +Z 看，水平方向与镜面 UV 相反。
  target.texture.repeat.x = -1;
  target.texture.offset.x = 1;
  const surface = new THREE.Mesh(geometry,
    new THREE.MeshBasicMaterial({ map: target.texture, color: 0xf5f8fa }));
  surface.position.set(0, y, z);
  surface.visible = false;
  frame.add(surface);
  const perspective = new THREE.PerspectiveCamera();
  const ortho = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, .002, 40);
  const halfTurn = new THREE.Quaternion(0, 1, 0, 0);
  const eye = new THREE.Vector3(), inverse = new THREE.Matrix4();
  const frustum = new THREE.Frustum(), bounds = new THREE.Box3();
  const sky = new THREE.Color(0xb4c3cd);

  function render(renderer: THREE.WebGLRenderer, scene: THREE.Scene,
    main: THREE.PerspectiveCamera | THREE.OrthographicCamera, drawPlayer?: (draw: () => void) => void) {
    surface.visible = false;
    if (halo) halo.visible = lit && !frame.material.transparent;
    if (!frame.visible || frame.material.transparent) return;
    main.updateMatrixWorld();
    surface.updateWorldMatrix(true, false);
    frustum.setFromProjectionMatrix(inverse.multiplyMatrices(main.projectionMatrix, main.matrixWorldInverse));
    if (!frustum.intersectsBox(bounds.setFromObject(surface))) return;
    inverse.copy(surface.matrixWorld).invert();
    const camera = main instanceof THREE.PerspectiveCamera ? perspective : ortho;
    camera.quaternion.setFromRotationMatrix(surface.matrixWorld).multiply(halfTurn);
    if (camera === perspective) {
      eye.setFromMatrixPosition(main.matrixWorld).applyMatrix4(inverse);
      if (eye.z <= .01 || eye.lengthSq() > (bath ? 11 : 36)) return;
      camera.position.set(eye.x, eye.y, -eye.z).applyMatrix4(surface.matrixWorld);
      camera.projectionMatrix.makePerspective(eye.x - width / 2, eye.x + width / 2,
        height / 2 - eye.y, -height / 2 - eye.y, eye.z, 40);
    } else {
      // 俯视图中的平行光线经镜面反射后仍平行，以剪切投影保留观察方向。
      main.getWorldDirection(eye).transformDirection(inverse);
      if (eye.z > -.035) return;
      camera.position.setFromMatrixPosition(surface.matrixWorld);
      camera.projectionMatrix.elements[8] = 2 * eye.x / (eye.z * width);
      camera.projectionMatrix.elements[9] = -2 * eye.y / (eye.z * height);
    }
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const previous = renderer.getRenderTarget(), background = scene.background;
    const shadows = renderer.shadowMap.needsUpdate;
    try {
      scene.background = sky;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(target);
      const draw = () => renderer.render(scene, camera);
      if (drawPlayer) drawPlayer(draw);
      else draw();
      surface.visible = true;
    } finally {
      renderer.setRenderTarget(previous);
      renderer.shadowMap.needsUpdate = shadows;
      scene.background = background;
    }
  }
  return {
    render,
    setLight(value: boolean) { lit = value; },
    dispose() {
      if (halo) {
        halo.removeFromParent();
        halo.geometry.dispose();
        halo.material.dispose();
      }
      surface.removeFromParent();
      surface.material.dispose();
      surface.geometry.dispose();
      target.dispose();
    },
  };
}
