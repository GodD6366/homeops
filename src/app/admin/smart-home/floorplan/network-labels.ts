import * as THREE from 'three';

import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import type { Survey } from '@/app/server/smart-home/floorplan';

/** 给网络节点选择避开线管、尺寸数字和其他节点的位置，并为设备标记预留空间。 */
export function projectNetwork(
  markers: HTMLElement,
  camera: THREE.OrthographicCamera,
  widthMm: number,
  activeLayers: MapLayers | undefined,
  source: Survey | undefined,
  place: (button: HTMLButtonElement, x: number, y: number, active: boolean) => void,
) {
  const badges: { x: number; y: number; half: number }[] = [];
  const nodes = markers.querySelectorAll<HTMLButtonElement>('[data-network]');
  if (!nodes.length) return badges;
  const projected = new THREE.Vector3();
  const w = markers.clientWidth, h = markers.clientHeight;
  const diagram = markers.querySelector<SVGSVGElement>('[data-sheet]');
  const bounds = diagram ? { x: parseFloat(diagram.style.left), y: parseFloat(diagram.style.top),
    width: diagram.clientWidth, height: diagram.clientHeight } : undefined;
  const obstacles: THREE.Vector2[] = [];
  // 用同一投影采样管路和端点，优先将网络标签放入旁边的空白处。
  if (activeLayers?.power || activeLayers?.ethernet) {
    const point = new THREE.Vector2();
    for (const route of source?.routes ?? []) {
      if (!activeLayers?.[route.kind]) continue;
      for (const path of route.paths) {
        let prev: THREE.Vector2 | undefined;
        for (const [x, z, y] of path.points) {
          projected.set(x / 1000, y / 1000, z / 1000).project(camera);
          point.set((projected.x + 1) * w / 2, (1 - projected.y) * h / 2);
          if (prev) {
            const steps = Math.min(60, Math.ceil(prev.distanceTo(point) / 15));
            for (let j = 1; j < steps; j++) obstacles.push(prev.clone().lerp(point, j / steps));
          }
          prev = point.clone();
          obstacles.push(prev);
        }
      }
    }
  }
  const links = markers.querySelectorAll<SVGGElement>('[data-leader]');
  // 细引线落在实际坐标，标签可避让彼此和设备标记，缩放时不把屏外节点吸到边缘。
  nodes.forEach((button, i) => {
    projected.set(Number(button.dataset.x), Number(button.dataset.y), Number(button.dataset.z)).multiplyScalar(.001).project(camera);
    const px = (projected.x + 1) * w / 2, py = (1 - projected.y) * h / 2;
    const hidden = px < 0 || py < 0 || px > w || py > h;
    button.hidden = hidden;
    const leader = links[i];
    if (leader) leader.style.display = hidden ? 'none' : '';
    if (hidden) return;
    const half = button.offsetWidth / 2;
    const padding = h < 540 ? 70 : 86;
    const lift = h < 540 ? 36 : 48;
    const side = px < w / 2 ? -1 : 1;
    const dx = (half + 24) * side;
    const dy = py < h / 2 ? -lift : lift;
    const choices = [[dx, dy], [dx, -dy], [0, dy], [0, -dy], [dx, 0], [-dx, dy], [-dx, -dy],
      [0, 2 * dy], [0, -2 * dy], [dx, 2 * dy], [dx, -2 * dy]];
    if (bounds) {
      // 接入卡片压缩画布后，四边可能完全没有空白，补充图纸内部的候选位置。
      const insideX = THREE.MathUtils.clamp(px, bounds.x + half + 5, bounds.x + bounds.width - half - 5);
      const insideY = THREE.MathUtils.clamp(py, bounds.y + 22, bounds.y + bounds.height - 22);
      for (const offset of [-lift, lift, 0]) {
        choices.push([insideX - px, insideY + offset - py], [insideX + offset - px, insideY - py]);
      }
      const extra = bounds.width * 1650 / widthMm + half + 10;
      const outer = (side < 0 ? bounds.x - extra : bounds.x + bounds.width + extra) - px;
      if (px + outer > half + 5 && px + outer < w - half - 5) {
        choices.unshift([outer, 0], [outer, -lift], [outer, lift]);
      } else {
        const above = py < bounds.y + bounds.height / 2;
        const vertical = bounds.width * 1650 / widthMm + 24;
        const outsideY = above ? bounds.y - vertical : bounds.y + bounds.height + vertical;
        const oppositeY = above ? bounds.y + bounds.height + vertical : bounds.y - vertical;
        choices.unshift([0, outsideY - py], [dx, outsideY - py], [-dx, outsideY - py], [0, oppositeY - py]);
      }
    }
    let x = px, y = py, best = Infinity;
    const minGap = button.offsetHeight + 6;
    for (const [ox, oy] of choices) {
      const cx = THREE.MathUtils.clamp(px + ox, half + 8, w - half - 8);
      const cy = THREE.MathUtils.clamp(py + oy, padding, h - padding);
      let penalty = Math.hypot(cx - px, cy - py) * .09;
      if (Math.abs(cx - px) < half + 5 && Math.abs(cy - py) < 25) penalty += 300;
      if (badges.some(b => Math.abs(b.x - cx) < b.half + half + 6 && Math.abs(b.y - cy) < minGap)) penalty += 2000;
      if (bounds) {
        const gap = bounds.width * 1580 / widthMm;
        const nearX = cx + half > bounds.x - gap && cx - half < bounds.x + bounds.width + gap;
        const nearY = cy + 20 > bounds.y - gap && cy - 20 < bounds.y + bounds.height + gap;
        if (nearX && nearY) penalty += cx - half < bounds.x || cx + half > bounds.x + bounds.width ||
          cy - 20 < bounds.y || cy + 20 > bounds.y + bounds.height ? 400 : 40;
      }
      for (const point of obstacles) {
        if (Math.abs(point.x - cx) < half + 5 && Math.abs(point.y - cy) < 22) penalty += 18;
      }
      if (penalty < best) {
        x = cx;
        y = cy;
        best = penalty;
      }
    }
    badges.push({ x, y, half });
    if (leader) {
      leader.setAttribute('transform', 'translate(' + px + ' ' + py + ')');
      leader.querySelector('path')?.setAttribute('d', 'M0 0L' + (x - px) + ' ' + (y - py));
    }
    button.dataset.above = String(y > h / 2);
    place(button, x, y, false);
  });
  return badges;
}
