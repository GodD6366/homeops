import { isAvailable, travelLimits } from '@/app/utils/scene-controls';

import type { ModelEffect } from 'openhome-3d';
import type { Placement } from '@/app/server/smart-home/floorplan';
import type { MotionState } from '@/app/types/smart-home.type';

/** 可单独收合的隐形杆在日常行程上限仍露出一小截，只有收合信号才将杆和吊索藏入顶槽。 */
export function rodPose(item: Placement, reading?: MotionState, values?: MotionState[]) {
  const foldId = item.variant === 'flush' && item.readings.find(id => id.startsWith('switch.'));
  const folded = foldId && values?.find(v => v.id === foldId);
  if (folded && folded.state === 'on') return { drop: 0, label: '已收进顶槽' };
  const position = reading?.details.current_position;
  if (!reading || reading.domain !== 'cover' || typeof position !== 'number' ||
      ['unknown', 'unavailable'].includes(reading.state)) return;
  const range = travelLimits(item, reading.id === item.channels?.rod2 ? 'rod2' : 'main', values ?? []);
  const [up, down] = range ? [range.up, range.down] : item.rodTravel ?? [0, 100];
  const travel = Math.max(0, Math.min(1, (position - up) / (down - up)));
  // 独立收合机型保留约 2% 的吊索长度作示意，双杆继续按各自的原始行程绘制。
  const lip = foldId ? 2 : 0;
  const drop = lip + (100 - lip) * travel;
  const label = foldId && travel === 0 ? '已升顶 · ' + position + '%' : '位置 ' + position + '%';
  return { drop, label };
}

const FAN_SPEEDS = new Map([
  ['静音', .18], ['一档', .25], ['低风', .25], ['二档', .48], ['中风', .55], ['三档', .72],
  ['四档', .87], ['五档', 1], ['高风', .86], ['强风', 1],
  ['quiet', .18], ['low', .25], ['medium', .55], ['high', .86], ['turbo', 1],
]);

/** 有实际动作时，以它为准。恒温待机、除霜等状态不等于持续送风。 */
function climate(entity: MotionState): ModelEffect | undefined {
  const { hvac_action: action, fan_mode: fan } = entity.details;
  if (entity.state === 'off' || fan === 'off') return;
  const strength = FAN_SPEEDS.get(String(fan));
  switch (action ?? entity.state) {
    case 'heat': case 'heating': return { kind: 'heat', strength };
    case 'cool': case 'cooling': return { kind: 'cool', strength };
    case 'dry': case 'drying': return { kind: 'dry', strength };
    case 'fan_only': case 'fan': return { kind: 'fan', strength };
  }
}

const WORKING = new Set(['工作中', '运行中', '洗涤中', '漂洗中', '脱水中', '烘干中', '清洗中',
  '加热中', '烹饪中', '煮饭中', '煮饭', '预热中', '消毒中', '洗碗中', '洗涤', '漂洗', '脱水', '烘干',
  'working', 'running', 'washing', 'drying', 'cooking', 'spinning', 'rinsing', 'heating']);

/** 只解释已经核对归属的通道。离线、待机和未知的工作码都不猜测动作。 */
export function deviceMotion(item: Placement, values: MotionState[]): ModelEffect | undefined {
  if (!item.deviceId) return;
  const at = (id?: string) => values.find(v => v.id === id && v.deviceId === item.deviceId && isAvailable(v));
  const main = at(item.readings[0]);
  const state = main?.state;
  const working = (index: number) => WORKING.has(at(item.readings[index])?.state.toLowerCase() ?? '');
  switch (item.model) {
    case 'vent':
      if (main?.domain === 'climate') {
        const mode = climate(main);
        if (mode) return mode;
        const fresh = at(item.readings[1]);
        if (fresh?.domain === 'fan' && fresh.state === 'on' && fresh.details.percentage !== 0)
          return { kind: 'fan', strength: Number(fresh.details.percentage ?? 50) / 100 };
      }
      break;
    case 'bathFan': {
      if (at(item.readings[2])?.state === 'on') return { kind: 'heat' };
      if (at(item.channels?.exhaust)?.state === 'on') return { kind: 'extract' };
      if (main?.domain === 'climate') return climate(main);
      break;
    }
    case 'purifier':
      if (state === 'on' && main?.details.percentage !== 0)
        return { kind: 'purify', strength: Number(main?.details.percentage ?? 50) / 100 };
      break;
    case 'humidifier': {
      const water = at(item.channels?.water);
      const fault = at(item.channels?.fault);
      if (item.channels?.water && !(Number(water?.state) > 0)) break;
      if (item.channels?.fault && (!fault || !['0', 'Normal', '无故障', 'null'].includes(fault.state))) break;
      if (state === 'on') return { kind: 'humidify' };
      break;
    }
    case 'hood': {
      const gear = at(item.channels?.gear)?.state;
      if (state === 'on') return { kind: 'extract', strength: gear === '低挡' ? .28 : gear === '高挡' || gear === '超强' ? 1 : .6 };
      break;
    }
    case 'speaker': if (state === 'playing') return { kind: 'sound' }; break;
    case 'tv': case 'tvStand': if (state === 'playing') return { kind: 'screen' }; break;
    case 'washer': case 'dryer': case 'wallWasher': case 'hob': {
      const active = (index: number) => working(index) || (item.model === 'hob' &&
        ['on', 'burning', '燃烧中', '点燃'].includes(at(item.readings[index])?.state.toLowerCase() ?? ''));
      const first = active(0);
      const second = (item.model === 'washer' || item.model === 'hob') && active(1);
      if (first || second) return { kind: item.model === 'hob' ? 'burn' : 'spin',
        part: first && second ? 'both' : first ? 'first' : 'second' };
      break;
    }
    case 'rice': case 'oven': case 'dishwasher':
      if (working(0)) return { kind: 'cycle' };
      break;
    case 'heaterCabinet':
      if (state === '内循环' || state === '用水中') return { kind: 'water' };
      break;
    case 'fridge':
      if (main && ['速冷', '速冻', '速冷速冻'].includes(at(item.channels?.fridgeMode)?.state ?? ''))
        return { kind: 'chill' };
      break;
    case 'occupancy': if (state === '有人' || state === 'on') return { kind: 'presence' }; break;
    case 'computer': case 'monitor': if (state === 'on') return { kind: 'powered' }; break;
  }
}
