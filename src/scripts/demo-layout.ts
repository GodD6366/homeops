import type { MeshSnapshot } from '@/app/netdash/v2/telemetry';
import type { HomePlan } from '@/app/server/smart-home/floorplan';

type Point = [number, number];
const box = (x: number, z: number, right: number, bottom: number): Point[] =>
  [[x, z], [right, z], [right, bottom], [x, bottom]];

/** 在独立的毫米网格上重画，各区只保留通用用途与大致相邻关系。 */
export function demoLayout(mesh: MeshSnapshot) {
  const widthMm = 12800, heightMm = 8800;
  const outline = box(0, 0, widthMm, heightMm);
  const areas = [
    ['客厅', 'living', 6000, 0, 10400, 4100],
    ['餐厅', 'tile', 6000, 4100, 10000, 6400],
    ['厨房', 'tile', 4200, 6400, 10000, 8800],
    ['主卧', 'bedroom', 0, 0, 4200, 4400],
    ['次卧', 'bedroom', 0, 4400, 4200, 8800],
    ['书房', 'bedroom', 10400, 0, 12800, 4100],
    ['主卫', 'wet', 4200, 0, 6000, 2800],
    ['客卫', 'wet', 10000, 6400, 12800, 8800],
    ['玄关', 'tile', 10000, 4100, 12800, 6400],
    ['走廊', 'tile', 4200, 2800, 6000, 6400],
  ] as const;
  const rooms = areas.map(([name, tint, x, z, right, bottom], i) => ({
    id: 'zone-' + i, name, tint, poly: box(x, z, right, bottom),
    labelPos: [(x + right) / 2, (z + bottom) / 2 - 180],
    probePos: [(x + right) / 2, (z + bottom) / 2 + 180],
  }));
  const walls: HomePlan['walls'] = outline.map(([x1,y1], i) => ({
    x1, y1, x2: outline[(i + 1) % 4][0], y2: outline[(i + 1) % 4][1], kind: 'exterior',
  }));
  const doors: HomePlan['doors'] = [];
  // 门洞和碰撞墙共用端点。第一端是合页，厨房的宽通道只做门套。
  function partition(axis: 'x' | 'z', fixed: number, start: number, end: number,
    gaps: [number, number, ('reverse' | 'open')?][] = []) {
    const segment = (a: number, b: number) => axis === 'x'
      ? { x1: fixed, y1: a, x2: fixed, y2: b }
      : { x1: a, y1: fixed, x2: b, y2: fixed };
    let from = start;
    for (const [a, b, mode] of gaps) {
      walls.push({ ...segment(from, a), kind: 'partition' });
      const opening = mode === 'reverse' ? segment(b, a) : segment(a, b);
      doors.push(mode === 'open' ? { ...opening, height: 2440 } : { ...opening, swing: 1 });
      from = b;
    }
    walls.push({ ...segment(from, end), kind: 'partition' });
  }
  partition('x', 4200, 0, 8800, [[1450, 2350], [3100, 4000, 'reverse'], [4800, 5700]]);
  partition('z', 4400, 0, 4200);
  partition('x', 6000, 0, 2800);
  partition('z', 2800, 4200, 6000);
  partition('x', 10400, 0, 4100, [[3050, 3950, 'reverse']]);
  partition('z', 4100, 10400, 12800);
  partition('z', 6400, 4200, 12800, [[4900, 6500, 'open'], [10350, 11250]]);
  partition('x', 10000, 6400, 8800);
  return {
    version: 1 as const, widthMm, heightMm, outline, rooms, walls, doors,
    defaultApPins: { AC: { x: 12000, y: 4250 }, 'AP-A': { x: 4400, y: 4300 }, 'AP-B': { x: 10200, y: 2300 } },
    controllerId: 'AC', apAddresses: Object.fromEntries(mesh.nodes.map(n => [n.model, n.ip])),
  };
}
