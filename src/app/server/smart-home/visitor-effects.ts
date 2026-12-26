import { deviceMotion, rodPose } from '@/app/admin/smart-home/floorplan/device-motion';
import { visitorItemId, visitorSlot } from '@/app/server/smart-home/floorplan-share';
import { subscribeScene } from '@/app/server/smart-home/floorplan-stream';
import { isAvailable } from '@/app/utils/scene-controls';

import type { HomePlan } from '@/app/server/smart-home/floorplan';
import type { MotionState, SceneReading, VisitorEffect } from '@/app/types/smart-home.type';

const LAMPS = new Set(['ceiling', 'strip', 'downlight', 'spot', 'bathFan', 'airer']);
const AIR = new Set(['vent', 'bathFan', 'purifier', 'humidifier', 'hood']);
const DRAPES = new Set(['curtain', 'sheer']);

/** 仅订阅图中有名称、已关联的设备，限制为绘图和读数使用的实体类型。 */
function bindingsFor(plan: HomePlan) {
  const bindings = new Map<string, string>();
  for (const item of plan.items) {
    const { deviceId } = item;
    if (!deviceId || !item.name) continue;
    for (const id of item.readings) {
      if (visitorSlot(id, 0, 0)) bindings.set(id, deviceId);
    }
  }
  return bindings;
}

const UNITS = new Set(['%', 'mg/m³', '°C', 'μg/m³', 'µg/m³', 'min', 's', '% available', 'W', 'kWh', 'lx',
  'ppm', 'L/min', 'L', 'm³', 'V', 'A', 'dB', 'h', '天', '分钟', '秒']);

/** 只下发有限长度的家电状态、数值和已筛选的绘图参数，不转发位置、媒体内容和属性原文。 */
export function visitorReadings(plan: HomePlan, current: ReadonlyMap<string, SceneReading>, bindings: Map<string, string>) {
  const rows: SceneReading[] = [];
  plan.items.forEach((item, index) => {
    if (!item.deviceId || !item.name) return;
    item.readings.forEach((key, slot) => {
      const reading = current.get(key);
      const id = visitorSlot(key, index, slot);
      if (!reading || !id || bindings.get(key) !== item.deviceId) return;
      const { state, details, updated, unit } = reading;
      const numeric = /^-?\d{1,9}(?:\.\d{1,9})?$/.test(state);
      const mode = /^(?:[\p{Script=Han}]{1,12}|[A-Za-z_ ]{1,20})$/u.test(state);
      rows.push({ id, state: numeric || mode ? state : 'unknown', updated, details, unit: unit && UNITS.has(unit) ? unit : '' });
    });
  });
  return rows;
}

function clamp(value: number, max: number) {
  return Math.min(max, Math.max(0, value));
}

/** 只允许已知动效、数值和临时模型编号通过，不透传 HA 原始值或自由文本。 */
export function visitorEffects(plan: HomePlan, entities: ReadonlyMap<string, MotionState>) {
  const result: VisitorEffect[] = [];
  plan.items.forEach((item, index) => {
    if (!item.deviceId) return;
    const lookup = (id: string) => {
      const entity = entities.get(id);
      if (entity?.deviceId === item.deviceId && isAvailable(entity)) return entity;
    };
    const values = item.readings.map(lookup).filter((e): e is MotionState => !!e);
    if (!values.length) return;
    const main = lookup(item.readings[0]);
    const effect: VisitorEffect = { id: visitorItemId(index) };
    if (LAMPS.has(item.model)) {
      const lamp = ['bathFan', 'airer'].includes(item.model) ? values.find(e => e.domain === 'light') : main;
      if (lamp?.domain === 'light' && lamp.state === 'on') {
        const { brightness, color_temp_kelvin: kelvin } = lamp.details;
        effect.lamp = {
          brightness: typeof brightness === 'number' ? clamp(brightness, 255) : 255,
          kelvin: typeof kelvin === 'number' ? clamp(kelvin, 7000) : 4000,
        };
      }
    }
    if (DRAPES.has(item.model) && main?.domain === 'cover') {
      const position = main.details.current_position;
      effect.opening = typeof position === 'number' ? clamp(position, 100) :
        main.state === 'open' ? 100 : main.state === 'closed' ? 0 : undefined;
    }
    if (item.model === 'airer') {
      effect.drops = item.readings.slice(0, item.variant === 'dual' ? 2 : 1)
        .map(id => rodPose(item, lookup(id), values)?.drop ?? null);
    }
    if (AIR.has(item.model)) {
      const flow = deviceMotion(item, values);
      switch (flow?.kind) {
        case 'cool': case 'heat': case 'dry': case 'fan': case 'purify': case 'humidify': case 'extract':
          effect.flow = { kind: flow.kind, strength: typeof flow.strength === 'number' && Number.isFinite(flow.strength)
            ? clamp(flow.strength, 1) : undefined };
      }
    }
    if (effect.lamp || effect.opening !== undefined || effect.drops || effect.flow) result.push(effect);
  });
  return result;
}

function toMotionStates(readings: ReadonlyMap<string, SceneReading>, bindings: Map<string, string>) {
  const states = new Map<string, MotionState>();
  for (const [id, { state, details }] of readings) {
    const deviceId = bindings.get(id);
    if (deviceId) states.set(id, { id, deviceId, domain: id.split('.')[0], state, details: { ...details } });
  }
  return states;
}

interface Feed {
  key: string;
  controller: AbortController;
  frame: { effects: VisitorEffect[]; readings: SceneReading[] } | null;
  idle?: ReturnType<typeof setTimeout>;
}
let feed: Feed | undefined;

/** 单实例内的访客共用一份受限订阅。最后一位访客离开后释放连接，失联时只展示模型。 */
export function readVisitorEffects(plan: HomePlan) {
  const key = JSON.stringify(plan.items);
  if (feed && key !== feed.key) feed.controller.abort();
  if (!feed) {
    const bindings = bindingsFor(plan);
    if (!bindings.size) return { effects: [], readings: [] };
    const next: Feed = { key, controller: new AbortController(), frame: null };
    try {
      subscribeScene(next.controller.signal, new Set(bindings.keys()), {
        bindings,
        update: current => {
          next.frame = {
            effects: visitorEffects(plan, toMotionStates(current, bindings)),
            readings: visitorReadings(plan, current, bindings),
          };
        },
        close: () => {
          clearTimeout(next.idle);
          if (feed === next) feed = undefined;
        },
      });
      feed = next;
    } catch {
      console.error('[smart-home] 访客实时效果订阅不可用');
      return null;
    }
  }
  const active = feed;
  clearTimeout(active.idle);
  active.idle = setTimeout(() => active.controller.abort(), 12_000);
  return active.frame;
}
