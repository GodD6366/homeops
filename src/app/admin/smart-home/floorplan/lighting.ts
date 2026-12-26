import * as THREE from 'three';

import { component } from 'openhome-3d';
import { inRoom } from '@/app/admin/smart-home/floorplan/models';

import type { HomePlan } from '@/app/server/smart-home/floorplan';
import type { StageState } from '@/app/types/smart-home.type';

function lampColor(kelvin: number) {
  // 屏幕示意色。保留冷光与白光的区别，避免高色温灯与夜间环境色混为一体。
  const t = THREE.MathUtils.clamp(kelvin, 2200, 7000);
  if (t < 4000) return new THREE.Color(0xff9c45).lerp(new THREE.Color(0xffe0b2), (t - 2200) / 1800);
  return new THREE.Color(0xffe0b2).lerp(new THREE.Color(0xe0f2ff), (t - 4000) / 3000);
}

/** 灯具在剖面图中可以隐藏，真实照明仍随 HA 状态、亮度、色温更新。 */
export function createLighting(scene: THREE.Scene, plan: HomePlan) {
  const lights = plan.items.flatMap(item => {
    const profile = component(item.model).light;
    if (!profile) return [];
    const pair = profile === 'pair' || profile === 'strip';
    const yaw = THREE.MathUtils.degToRad(item.yaw);
    const main = profile === 'main';
    const strip = profile === 'strip';
    return (pair ? [-1, 1] : [0]).map(side => {
      const offset = side * (item.width ?? 0) / (strip ? 4000 : 2000);
      const x = (item.x + offset * 1000 * Math.cos(yaw)) / 1000;
      const z = (item.z - offset * 1000 * Math.sin(yaw)) / 1000;
      const lamp = new THREE.SpotLight(0xffeecb, 0, main ? 5.2 : 4.1, main ? 1.05 : strip ? .89 : .75, .83, 1.72);
      lamp.position.set(x, item.base / 1000 - .06, z);
      lamp.target.position.set(x, 0, z);
      lamp.visible = false;
      lamp.shadow.mapSize.set(512, 512);
      lamp.shadow.bias = -.0004;
      lamp.shadow.normalBias = .009;
      scene.add(lamp, lamp.target);
      return { item, lamp, power: main ? 23 : strip ? 5.5 : 12 };
    });
  });
  return {
    sync(states: ReadonlyMap<string, StageState>, room?: HomePlan['zones'][number], walking = false) {
      let shadows = 0;
      for (const { item, lamp, power } of lights) {
        const entity = states.get(item.id);
        const enabled = inRoom(room, item) && entity?.domain === 'light' && entity.state === 'on';
        const brightness = entity?.details.brightness;
        const kelvin = entity?.details.color_temp_kelvin;
        // 低视角下多盏筒灯照射区域重叠，保留亮度比例，给地面高光留余量。
        lamp.intensity = enabled ? power * (walking ? .48 : 1) * (typeof brightness === 'number'
          ? THREE.MathUtils.clamp(brightness / 255, 0, 1) : 1) : 0;
        lamp.color.copy(lampColor(typeof kelvin === 'number' ? kelvin : 4000));
        lamp.visible = lamp.intensity > 0;
        // 漫游保留日光阴影和地面接触阴影，避免逐像素采样全屋射灯阴影。
        lamp.castShadow = !walking && lamp.visible && shadows++ < 4;
      }
    },
    dispose() {
      for (const { lamp } of lights) {
        scene.remove(lamp, lamp.target);
        lamp.dispose();
      }
    },
  };
}
