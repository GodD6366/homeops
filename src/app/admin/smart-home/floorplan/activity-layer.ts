import * as THREE from 'three';

import { createModelEffect } from 'openhome-3d';

import type { ModelEffect, ModelMesh } from 'openhome-3d';
import type { Placement } from '@/app/server/smart-home/floorplan';

interface Instance {
  state: ModelEffect;
  effect: ReturnType<typeof createModelEffect>;
  bounds: THREE.Box3;
}

/** 特效不进入家具包围盒、阴影和拾取树。仅在屏内有运行中的设备时驱动 WebGL。 */
export function createActivityLayer(scene: THREE.Scene, camera: THREE.Camera, paint: () => void) {
  const root = new THREE.Group();
  scene.add(root);
  const instances = new Map<string, Instance>();
  const visible: Instance[] = [];
  const frustum = new THREE.Frustum();
  const transform = new THREE.Matrix4();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0, previous = 0, seconds = 0;

  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const elapsed = now - previous;
    if (elapsed < 1000 / 24 - 1) return;
    previous = now;
    seconds += Math.min(elapsed, 100) / 1000;
    for (const { effect } of visible) effect.update(seconds);
    paint();
  }

  function schedule() {
    const active = visible.length && !document.hidden && !reduced.matches;
    if (active && !frame) {
      previous = performance.now();
      frame = requestAnimationFrame(tick);
    } else if (!active && frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', schedule);

  return {
    root,
    get animated() { return visible.length > 0 && !reduced.matches; },
    sync(item: Placement, mesh: ModelMesh, state?: ModelEffect) {
      const old = instances.get(item.id);
      if (old && old.state.kind === state?.kind && old.state.strength === state.strength &&
          old.state.part === state.part) return;
      if (old) {
        old.effect.dispose();
        instances.delete(item.id);
      }
      if (!state) return;
      const effect = createModelEffect(item, state);
      effect.root.position.copy(mesh.position);
      effect.root.quaternion.copy(mesh.quaternion);
      effect.update(seconds);
      root.add(effect.root);
      instances.set(item.id, { state, effect, bounds: new THREE.Box3().setFromObject(effect.root) });
    },
    project(view = camera) {
      frustum.setFromProjectionMatrix(transform.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse));
      visible.length = 0;
      for (const instance of instances.values()) {
        if (instance.effect.animated && frustum.intersectsBox(instance.bounds)) visible.push(instance);
      }
      schedule();
    },
    dispose() {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', schedule);
      reduced.removeEventListener('change', schedule);
      for (const { effect } of instances.values()) effect.dispose();
      root.removeFromParent();
      instances.clear();
      visible.length = 0;
    },
  };
}
