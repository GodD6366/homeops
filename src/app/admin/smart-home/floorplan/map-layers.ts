import type { HomePlan, Survey } from '@/app/server/smart-home/floorplan';

export interface MapLayers {
  pins: 'controls' | 'devices';
  hidePins: boolean;
  furniture: 'full' | 'simple' | 'devices';
  ceiling: boolean;
  effects: boolean;
  network: boolean;
  ethernet: boolean;
  power: boolean;
  dimensions: boolean;
}

export const DEFAULT_LAYERS: MapLayers = {
  pins: 'controls', hidePins: false, furniture: 'full', effects: true, ceiling: false, network: false,
  ethernet: false, power: false, dimensions: false,
};

export const NETWORK_LAYERS: MapLayers = {
  ...DEFAULT_LAYERS, hidePins: true, network: true, ethernet: true,
};

/** 兼容之前分享的施工图链接。只有显式指定的图层会随链接开启。 */
export function parseLayers(value?: string): MapLayers {
  const keys = new Set(value?.split(','));
  const overlay = ['network', 'ethernet', 'power', 'dimensions'].some(key => keys.has(key));
  return {
    pins: keys.has('devices') ? 'devices' : 'controls',
    hidePins: keys.has('none') || (overlay && !keys.has('devices') && !keys.has('controls')),
    network: keys.has('network'), ethernet: keys.has('ethernet'), power: keys.has('power'),
    furniture: keys.has('empty') ? 'devices' : keys.has('simple') ? 'simple' : 'full',
    effects: !keys.has('still'), dimensions: keys.has('dimensions'), ceiling: keys.has('ceiling'),
  };
}

export function layerQuery(layers: MapLayers) {
  const keys: string[] = [];
  for (const key of ['network', 'ethernet', 'power', 'dimensions', 'ceiling'] as const) {
    if (layers[key]) keys.push(key);
  }
  if (!layers.effects) keys.push('still');
  if (layers.furniture === 'simple') keys.push('simple');
  if (layers.furniture === 'devices') keys.push('empty');
  // 隐藏与范围独立。保留原有的 none 链接，并记住隐藏前选择的「全部」。
  if (layers.hidePins) keys.push('none');
  if (layers.pins === 'devices' || (keys.length && !layers.hidePins)) keys.push(layers.pins);
  return keys.join(',');
}

type Zone = HomePlan['zones'][number];
type Point = Survey['routes'][number]['paths'][number]['points'][number];

function outline(zone: Zone) {
  const [l, t, r, b] = zone.bounds;
  return zone.outline ?? [[l,t],[r,t],[r,b],[l,b]];
}

/** 局部户型使用真实的凹形轮廓，避免把相邻房间的管线和 AP 留在画布上。 */
export function inZone(zone: Zone | undefined, x: number, z: number) {
  if (!zone?.walls) return true;
  const poly = outline(zone);
  let inside = false;
  for (let i = 0; i < poly.length; i++) {
    const [x1, z1] = poly[i], [x2, z2] = poly[(i + 1) % poly.length];
    if ((z1 > z) !== (z2 > z) && x < (x2 - x1) * (z - z1) / (z2 - z1) + x1) inside = !inside;
  }
  return inside;
}

/** 沿墙线分段并插值高度，展示、选线和照片列表共用裁切结果。 */
export function zoneSurvey(survey: Survey | undefined, zone?: Zone): Survey | undefined {
  if (!survey || !zone?.walls) return survey;
  const poly = outline(zone);
  function clip(points: Point[]) {
    const paths: Point[][] = [];
    let current: Point[] | undefined;
    for (let i = 1; i < points.length; i++) {
      const [x,z,h] = points[i - 1];
      const dx = points[i][0] - x, dz = points[i][1] - z, dh = points[i][2] - h;
      const at = (t: number): Point => [x + t * dx, z + t * dz, h + t * dh];
      const cuts = [0, 1];
      for (let j = 0; j < poly.length; j++) {
        const [a,b] = poly[j], [c,d] = poly[(j + 1) % poly.length];
        const det = dx * (d - b) - dz * (c - a);
        if (!det) continue;
        const t = ((a - x) * (d - b) - (b - z) * (c - a)) / det;
        const u = ((a - x) * dz - (b - z) * dx) / det;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
      }
      cuts.sort((a,b) => a - b);
      for (let j = 1; j < cuts.length; j++) {
        const left = cuts[j - 1], right = cuts[j];
        if (right - left < 1e-7) continue;
        const [mx, mz] = at((left + right) / 2);
        if (!inZone(zone, mx, mz)) {
          current = undefined;
          continue;
        }
        if (!current) {
          current = [at(left)];
          paths.push(current);
        }
        current.push(at(right));
      }
    }
    return paths;
  }
  return {
    dimensions: survey.dimensions,
    panels: survey.panels.filter(({ at }) => inZone(zone, at[0], at[1])),
    routes: survey.routes.flatMap(route => {
      const paths = route.paths.flatMap(path => clip(path.points).map(points => ({ ...path, points })));
      return paths.length ? [{ ...route, paths }] : [];
    }),
  };
}
