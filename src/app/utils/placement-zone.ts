import type { HomePlan, Placement } from '@/app/server/smart-home/floorplan';
import type { DevicePose } from '@/app/server/smart-home/placement';

/** 跨房间移动时更新分区。墙上设备和餐区沿用原图的分区规则。 */
export function zoneAt(plan: HomePlan, item: Placement, point: DevicePose) {
  if (item.x === point.x && item.z === point.z) return item.zone;
  const room = plan.rooms.find(({ poly }) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [x, z] = poly[i], [x0, z0] = poly[j];
      if ((z > point.z) !== (z0 > point.z) && point.x < (x0 - x) * (point.z - z) / (z0 - z) + x) inside = !inside;
    }
    return inside;
  });
  const name = room?.name === '餐厅' ? '厨房' : room?.name;
  return name && plan.zones.some(zone => zone.name === name || zone.members?.includes(name)) ? name : item.zone;
}
