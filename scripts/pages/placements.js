import { zoneAt } from '@/app/utils/placement-zone';

// Apply edits to the synthetic plan only. No server actions or persistent browser storage.
export async function savePlacements(changes) {
  const { fixture, log } = window.parent.demo;
  const { plan } = fixture.house;
  for (const { id, after } of changes) {
    const index = plan.items.findIndex((item) => item.id === id);
    if (index < 0) return '无法找到演示设备';
    const pose = { ...after, zone: zoneAt(plan, plan.items[index], after) };
    Object.assign(plan.items[index], pose);
    Object.assign(fixture.visitor.items[index], pose);
  }
  log('更新演示户型布局');
}
