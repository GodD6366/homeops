import * as THREE from 'three';

interface Obstacle { x: number; y: number; half: number }

/** 虚线表示 AP 的接入关系。端点跟随设备模型投影，编号避开节点卡片和其他编号。 */
export function projectClients(
  markers: HTMLElement, camera: THREE.Camera, points: Map<string, THREE.Vector3>, badges: Obstacle[],
) {
  const ap = markers.querySelector<HTMLElement>('[data-network][aria-expanded=true]');
  if (!ap) return;
  const w = markers.clientWidth, h = markers.clientHeight;
  const anchor = new THREE.Vector3(Number(ap.dataset.x), Number(ap.dataset.y), Number(ap.dataset.z)).multiplyScalar(.001).project(camera);
  const ax = (1 + anchor.x) * w / 2, ay = (1 - anchor.y) * h / 2;
  const groups = markers.querySelectorAll<SVGGElement>('[data-client-link]');
  const pad = h < 500 ? 68 : 82;
  const targets: Obstacle[] = [];
  const origin = markers.getBoundingClientRect();
  const labels = Array.from(markers.querySelectorAll('[data-sheet] text, [data-anchor]:not([hidden])'),
    label => label.getBoundingClientRect());
  markers.querySelectorAll<HTMLButtonElement>('[data-client]').forEach((button, i) => {
    const point = points.get(button.dataset.item ?? '');
    const group = groups[i];
    if (!point || !group) return;
    const v = point.clone().project(camera);
    const px = (v.x + 1) * w / 2, py = (1 - v.y) * h / 2;
    const hidden = px < 0 || px > w || py < 0 || py > h;
    group.style.display = hidden ? 'none' : '';
    button.hidden = hidden;
    if (hidden) return;
    const half = button.offsetWidth / 2;
    let x = px, y = py, best = Infinity;
    for (let ring = 0; ring <= 8; ring++) {
      const steps = ring ? 16 : 1;
      for (let step = 0; step < steps; step++) {
        const angle = step * Math.PI * 2 / steps;
        const cx = THREE.MathUtils.clamp(px + Math.sin(angle) * ring * 25, half + 4, w - half - 4);
        const cy = THREE.MathUtils.clamp(py - Math.cos(angle) * ring * 22, pad, h - pad);
        const collision = (b: Obstacle) => Math.abs(b.x - cx) < b.half + half + 5 && Math.abs(b.y - cy) < 36;
        const left = cx + origin.left, top = cy + origin.top;
        const obscured = labels.some(r => left + half + 3 > r.left && left - half - 3 < r.right &&
          top + 18 > r.top && top - 18 < r.bottom);
        const cost = Math.hypot(cx - px, cy - py) + (badges.some(collision) ? 750 : 0) +
          (targets.some(collision) ? 800 : 0) + (obscured ? 450 : 0) +
          (Math.abs(cx - px) < 22 && Math.abs(cy - py) < 20 ? 45 : 0);
        if (cost < best) {
          x = cx;
          y = cy;
          best = cost;
        }
      }
      if (best < 400) break;
    }
    targets.push({ x, y, half });
    const lift = Math.min(65, Math.hypot(ax - px, ay - py) * .32);
    group.querySelector('path')?.setAttribute('d', `M${ax} ${ay} Q${(ax + px) / 2} ${(ay + py) / 2 - lift} ${px} ${py}`);
    const line = group.querySelector('line');
    line?.setAttribute('x1', String(px));
    line?.setAttribute('y1', String(py));
    line?.setAttribute('x2', String(x));
    line?.setAttribute('y2', String(y));
    group.querySelector('circle')?.setAttribute('cx', String(px));
    group.querySelector('circle')?.setAttribute('cy', String(py));
    button.style.left = x + 'px';
    button.style.top = y + 'px';
    button.style.setProperty('--offset', Math.max(108 - x, Math.min(0, w - x - 108)) + 'px');
    button.dataset.above = String(y > h / 2);
  });
}
