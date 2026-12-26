import { z } from 'zod';

import { connection } from '@/app/server/smart-home/assistant';
import { readHomePlan } from '@/app/server/smart-home/floorplan';

import { SCENE_MODES, SCENE_NUMBERS } from '@/app/types/smart-home.type';
import { AIR_MODES, HUMIDITY_MODES } from '@/app/utils/scene-controls';

import type { SceneReading } from '@/app/types/smart-home.type';

const MODES: Record<typeof SCENE_MODES[number], readonly string[]> = {
  mode: HUMIDITY_MODES,
  preset_mode: AIR_MODES,
  hvac_action: ['off', 'idle', 'heating', 'cooling', 'drying', 'fan', 'defrosting', 'preheating', 'unknown', 'unavailable'],
  fan_mode: ['自动', '静音', '低风', '中风', '高风', '强风', '一档', '二档', '三档', '四档', '五档',
    'auto', 'low', 'medium', 'high', 'quiet', 'turbo', 'off'],
};

// 只订阅动效对应的工作状态，双桶洗衣机和双灶各有两个独立通道。
const ACTIVITY_SLOTS = new Map([
  ['washer', 2], ['hob', 2], ['dryer', 1], ['wallWasher', 1], ['rice', 1], ['oven', 1],
  ['dishwasher', 1], ['heaterCabinet', 1], ['occupancy', 1], ['computer', 1], ['monitor', 1],
]);

const UPDATE = z.object({
  s: z.string().optional(),
  lc: z.number().optional(),
  lu: z.number().optional(),
  a: z.record(z.string(), z.unknown()).optional(),
});
const EVENT = z.object({
  a: z.record(z.string(), UPDATE).optional(),
  c: z.record(z.string(), z.object({
    '+': UPDATE.optional(),
    '-': z.object({ a: z.array(z.string()).optional() }).optional(),
  })).optional(),
  r: z.array(z.string()).optional(),
});


/** HA subscribe_entities 先发快照，再发差量。只保留绘图与面板用的数值、已知模式。 */
function applyEvent(raw: unknown, allowed: Set<string>, current: Map<string, SceneReading>) {
  const event = EVENT.parse(raw);
  function merge(id: string, change: z.infer<typeof UPDATE>, remove: string[] = []) {
    if (!allowed.has(id)) return;
    const previous = current.get(id);
    const details = { ...previous?.details };
    for (const key of SCENE_NUMBERS) {
      const next = change.a?.[key];
      if (typeof next === 'number' && Number.isFinite(next)) details[key] = next;
      else if (next !== undefined || remove.includes(key)) delete details[key];
    }
    for (const key of SCENE_MODES) {
      const next = change.a?.[key];
      const modes = MODES[key];
      if (typeof next === 'string' && modes.includes(next)) details[key] = next;
      else if (key === 'hvac_action' && next != null) details[key] = 'unknown';
      else if (next !== undefined || remove.includes(key)) delete details[key];
    }
    const unit = change.a?.unit_of_measurement;
    current.set(id, {
      id, state: change.s ?? previous?.state ?? 'unknown', details,
      unit: typeof unit === 'string' ? unit : remove.includes('unit_of_measurement') ? undefined : previous?.unit,
      updated: Math.round(1000 * (change.lu ?? change.lc ?? Date.now() / 1000)),
    });
  }
  for (const [id, value] of Object.entries(event.a ?? {})) {
    current.delete(id);
    merge(id, value);
  }
  for (const [id, change] of Object.entries(event.c ?? {})) merge(id, change['+'] ?? {}, change['-']?.a);
  for (const id of event.r ?? []) {
    current.delete(id);
    merge(id, { s: 'unavailable' });
  }
}

interface SceneHooks {
  update: (readings: ReadonlyMap<string, SceneReading>) => void;
  close: () => void;
  heartbeat?: () => void;
  bindings?: ReadonlyMap<string, string>;
}

/** 仅在服务端接收 HA 差量，管理页与访客页各自决定订阅范围和下发字段。 */
export function subscribeScene(signal: AbortSignal, ids: Set<string>, hooks: SceneHooks) {
  const { origin, token } = connection();
  const current = new Map<string, SceneReading>();
  const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/api/websocket');
  let closed = false;
  let pong = Date.now();
  let sequence = 2;
  const subscribe = () => ws.send(JSON.stringify({ id: 2, type: 'subscribe_entities', entity_ids: [...ids] }));
  const started = Date.now();
  const heartbeat = setInterval(() => {
    if (Date.now() - started > (hooks.bindings ? 300000 : 120000) || Date.now() - pong > 30000) return stop();
    if (ws.readyState !== WebSocket.OPEN) return stop();
    ws.send(JSON.stringify({ type: 'ping', id: ++sequence }));
    hooks.heartbeat?.();
  }, 12000);
  const stop = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    signal.removeEventListener('abort', stop);
    ws.close();
    hooks.close();
  };
  signal.addEventListener('abort', stop, { once: true });
  ws.onclose = ws.onerror = stop;
  ws.onmessage = event => {
    if (closed) return;
    try {
      const message = JSON.parse(String(event.data));
      if (message.type === 'auth_invalid' || message.success === false) return stop();
      if (message.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
      if (message.type === 'auth_ok') {
        if (hooks.bindings) ws.send(JSON.stringify({ id: 1, type: 'config/entity_registry/list' }));
        else subscribe();
      }
      if (hooks.bindings && message.type === 'result' && message.id === 1) {
        // 访客按注册表再次核对归属，避免重装或重命名后把别的设备画到旧模型上。
        const verified = new Set<string>();
        for (const row of message.result) {
          if (ids.has(row.entity_id) && hooks.bindings.get(row.entity_id) === row.device_id) verified.add(row.entity_id);
        }
        ids = verified;
        if (!ids.size) return stop();
        subscribe();
      }
      if (message.type === 'pong') pong = Date.now();
      if (message.type === 'event' && message.id === 2) {
        applyEvent(message.event, ids, current);
        hooks.update(current);
      }
    } catch {
      console.error('[smart-home] 户型状态流解析失败');
      stop();
    }
  };
  return stop;
}

/** 仅向已鉴权的页面转发本机户型绑定的设备状态。定期断开重连，让会话和模块开关重新校验。 */
export async function floorplanStream(signal: AbortSignal, headers: HeadersInit) {
  const plan = await readHomePlan();
  const ids = new Set(plan?.items.filter(item => item.deviceId).flatMap(item => item.readings.filter((id, index) =>
    /^(light|cover|climate|humidifier|fan|media_player)\./.test(id) ||
    Object.values(item.channels ?? {}).includes(id) || (item.model === 'hood' && id === item.readings[0]) ||
    (index < (ACTIVITY_SLOTS.get(item.model) ?? 0) && /^(sensor|binary_sensor|switch)\./.test(id)) ||
    (item.model === 'bathFan' && index === 2 && id.startsWith('switch.')) ||
    (item.model === 'airer' && item.variant === 'flush' && id.startsWith('switch.')),
  )));
  if (signal.aborted || !ids.size) return new Response(null, { status: 204, headers });
  const encoder = new TextEncoder();
  let stop: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      stop = subscribeScene(signal, ids, {
        update: current => controller.enqueue(encoder.encode('data: ' + JSON.stringify([...current.values()]) + '\n\n')),
        heartbeat: () => controller.enqueue(encoder.encode(': heartbeat\n\n')),
        close: () => {
          try { controller.close(); } catch { /* 浏览器已取消读取 */ }
        },
      });
      controller.enqueue(encoder.encode('retry: 2500\n\n'));
    },
    cancel() { stop(); },
  });
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'text/event-stream; charset=utf-8');
  responseHeaders.set('X-Accel-Buffering', 'no');
  responseHeaders.set('Cache-Control', 'private, no-cache, no-store, no-transform');
  return new Response(stream, { headers: responseHeaders });
}
