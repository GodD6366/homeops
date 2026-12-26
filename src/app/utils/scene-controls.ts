import type { Placement } from '@/app/server/smart-home/floorplan';
import type { MotionState } from '@/app/types/smart-home.type';

export const CHANNELS = ['main', 'lamp', 'rod2', 'cold', 'freeze', 'fridgeMode', 'zoneMode', 'exhaust', 'gear'] as const;
export type Channel = typeof CHANNELS[number];
export const BINDINGS = [...CHANNELS, 'upper', 'lower', 'upper2', 'lower2', 'fault', 'water'] as const;
export const COOLING = ['手动', '智能', '速冷', '速冻'];
export const ZONES = ['干货', '母婴', '零度'];
export const GEARS = ['低挡', '中挡', '高挡', '超强'];
export const HVAC = ['cool', 'heat', 'dry', 'fan_only'] as const;
export const HUMIDITY_MODES = ['auto', 'normal', 'sleep', '最爱'];
export const AIR_MODES = ['自动', '睡眠', '最爱', '手动'];

const light = { main: 'light' };
const curtain = { main: 'cover' };
const profiles: Record<string, Partial<Record<Channel, string>>> = {
  ceiling: { ...light, lamp: 'light' }, strip: light, downlight: light, spot: light,
  curtain, sheer: curtain, vent: { main: 'climate' },
  humidifier: { main: 'humidifier' }, purifier: { main: 'fan' }, speaker: { main: 'media_player' },
  airer: { main: 'cover', rod2: 'cover', lamp: 'light' },
  bathFan: { lamp: 'light', exhaust: 'switch' },
  hood: { main: 'switch', lamp: 'light', gear: 'select' },
  fridge: { cold: 'number', freeze: 'number', fridgeMode: 'select', zoneMode: 'select' },
};

/** 客户端只能选择预定义通道。所属模型、实体和服务由服务端重新核对。 */
export function controlId(item: Placement, channel: Channel) {
  if (!item.deviceId || !Object.hasOwn(profiles, item.model)) return;
  if (channel === 'rod2' && item.variant !== 'dual') return;
  const domain = profiles[item.model][channel];
  const id = channel === 'main' ? item.readings[0] : item.channels?.[channel];
  if (domain && id?.startsWith(domain + '.') && item.readings.includes(id)) return id;
}

export function isAvailable<T extends { state: string }>(entity: T | undefined): entity is T {
  return !!entity && !!entity.state && !['unknown', 'unavailable'].includes(entity.state);
}

/** 起止限位仅用于校验，绝不把校准参数当作可写的升降目标。 */
export function travelLimits(item: Placement, channel: Channel, values: MotionState[]) {
  const second = channel === 'rod2';
  const upper = item.channels?.[second ? 'upper2' : 'upper'];
  const lower = item.channels?.[second ? 'lower2' : 'lower'];
  const get = (id: string) => values.find(e => e.id === id && e.deviceId === item.deviceId && e.domain === 'number');
  const up = upper ? Number(get(upper)?.state) : item.rodTravel?.[0];
  const down = lower ? Number(get(lower)?.state) : item.rodTravel?.[1];
  if (up == null || down == null || !Number.isInteger(up) || !Number.isInteger(down) ||
      up < 0 || down < 0 || up > 100 || down > 100 || up === down) return;
  return { up, down, min: Math.min(up, down), max: Math.max(up, down) };
}
