import type { Survey } from '@/app/server/smart-home/floorplan';

type Point = [number, number, number];
type Bend = [number, number];

/** 演示户型的虚构管线。平面拐点用毫米，末端降到设备高度，支线从接线点分出。 */
export function demoWiring(): Pick<Survey, 'panels' | 'routes'> {
  const cabinet: Point = [12000, 4250, 1100];
  const board: Point = [12600, 6070, 1600];
  const routes: Survey['routes'] = [];
  function run(kind: 'ethernet' | 'power', id: string, name: string, bends: Bend[], end: Point) {
    const data = kind === 'ethernet';
    const source = data ? cabinet : board;
    const height = data ? 2330 : 2510;
    const path = [[source[0], source[1]], ...bends, [end[0], end[1]]];
    const points: Point[] = [source, ...path.map(([x,z]): Point => [x,z,height]), end];
    const route: Survey['routes'][number] = {
      id, kind, name, note: (data ? '玄关弱电箱 · 六类网线' : '玄关配电箱 · 独立回路') + ' · 虚构示意',
      frames: [], paths: [{ points }],
    };
    routes.push(route);
    return (from: Bend, to: Point) => {
      const points: Point[] = [[...from, height]];
      if (from[0] !== to[0] || from[1] !== to[1]) points.push([to[0],to[1],height]);
      route.paths.push({ points: [...points, to] });
    };
  }
  // 配线架的每个端口独立回箱，在走廊上方分开排布。
  run('ethernet','ap-a','走廊 AP-A', [[12000,4300]], [4400,4300,2260]);
  run('ethernet','ap-b','客厅 AP-B', [[10200,4250]], [10200,2300,2260]);
  run('ethernet','av','客厅 · 影音柜', [[12000,4070],[6160,4070]], [6160,1500,820]);
  run('ethernet','audio','客厅 · 音响面板', [[12000,3930],[6330,3930]], [6330,2390,540]);
  run('ethernet','office','书房 · 工作站', [[12140,4250]], [12140,450,760]);
  run('ethernet','desk','书房 · 备用网口', [[11000,4250]], [11000,220,350]);
  run('ethernet','master','主卧 · 电视墙', [[12000,4440],[4000,4440]], [4000,920,1150]);
  run('ethernet','second','次卧 · 阅读区', [[12000,4600],[1690,4600]], [1690,4720,790]);
  run('ethernet','kitchen','厨房 · 智能屏', [[12000,6250],[7510,6250]], [7510,6690,1100]);
  run('ethernet','door','玄关 · 可视门铃', [[12580,4250]], [12580,4960,1450]);

  const hall = run('power','hall','玄关、餐厅与走廊照明', [[12600,5250],[8000,5250],[8000,4600]], [5100,4600,2540]);
  hall([11400,5250],[11400,5250,2540]);
  hall([8000,5250],[8000,5250,2540]);
  const living = run('power','living','客厅与书房照明', [[12600,2050],[11600,2050]], [8200,2050,2540]);
  living([11600,2050],[11600,2050,2540]);
  const beds = run('power','bed-lights','主卧与次卧照明', [[12600,4820],[2100,4820]], [2100,2200,2540]);
  beds([2100,4820],[2100,6600,2540]);
  const wet = run('power','wet-lights','厨房与客卫照明', [[12600,7600],[11400,7600]], [7100,7600,2540]);
  wet([11400,7600],[11400,7600,2540]);
  const bath = run('power','bath','主卫照明与镜柜', [[12600,4980],[5800,4980],[5800,1400]], [5100,1400,2540]);
  bath([5800,2160],[5845,2160,1300]);
  run('power','air','客厅空调', [[12600,3770],[10280,3770]], [10280,1720,2220]);
  const media = run('power','tv','影音柜与客厅插座', [[12600,3600],[6020,3600]], [6020,1500,340]);
  media([6020,2390],[6130,2390,350]);
  run('power','desk-power','书房桌面插座', [[12600,280]], [11550,280,880]);
  const bedside = run('power','bedsides','卧室床头插座', [[12600,5450],[270,5450]], [270,760,520]);
  bedside([270,3120],[150,3120,520]);
  bedside([270,5450],[270,7860,520]);
  run('power','laundry','洗衣机与干衣机', [[12600,5920],[4640,5920]], [4640,8510,1200]);
  run('power','fridge','冰箱', [[12600,6810],[9420,6810]], [9420,8560,480]);
  const cook = run('power','cook','厨房台面与油烟机', [[12600,6990],[9850,6990],[9850,8440]], [7920,8440,1850]);
  cook([9850,6990],[9850,6640,1120]);
  const guestBath = run('power','guest-bath','客卫镜柜与智能马桶', [[12600,8560],[11700,8560]], [10700,8560,1350]);
  guestBath([11700,8560],[11700,8640,420]);
  return { panels: [
    { name: '玄关弱电箱', kind: 'ethernet', at: cabinet, controller: true },
    { name: '玄关配电箱', kind: 'power', at: board },
  ], routes };
}
