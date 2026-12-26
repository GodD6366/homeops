import { getRepositories } from '@/app/server/repositories';
import { isDemoHome } from '@/app/server/smart-home/private-site';
import { applyDemoControl } from '@/app/utils/demo-control';
import type { JsonValue } from '@/app/server/repositories/types';
import { z } from 'zod';

import { connection, liveHome } from '@/app/server/smart-home/assistant';
import { invalidateSmartHome, smartHomeDashboard } from '@/app/server/smart-home/dashboard';
import { readHomePlan } from '@/app/server/smart-home/floorplan';
import { CHANNELS, COOLING, GEARS, ZONES, controlId, isAvailable, travelLimits } from '@/app/utils/scene-controls';

import type { Placement } from '@/app/server/smart-home/floorplan';
import type { HomeEntity } from '@/app/types/smart-home.type';
import type { Channel } from '@/app/utils/scene-controls';

const COMMAND = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('lightOn'),
    brightness: z.number().int().min(1).max(100).optional(),
    kelvin: z.number().int().min(1500).max(8000).optional(),
  }),
  z.strictObject({ action: z.literal('lightOff') }),
  z.strictObject({ action: z.literal('open') }),
  z.strictObject({ action: z.literal('close') }),
  z.strictObject({ action: z.literal('stop') }),
  z.strictObject({ action: z.literal('position'), position: z.number().int().min(0).max(100) }),
  z.strictObject({
    action: z.literal('temperature'), mode: z.enum(['cool', 'heat']),
    temperature: z.number().min(16).max(31).multipleOf(.5),
  }),
  z.strictObject({ action: z.literal('mode'), mode: z.enum(['off', 'dry', 'fan_only', 'heat', 'cool']) }),
  z.strictObject({ action: z.literal('power'), on: z.boolean() }),
  z.strictObject({ action: z.literal('humidity'), humidity: z.number().int().min(1).max(100) }),
  z.strictObject({ action: z.literal('speed'), percentage: z.number().int().min(1).max(100) }),
  z.strictObject({ action: z.literal('volume'), volume: z.number().int().min(0).max(100) }),
  z.strictObject({ action: z.literal('preset'), mode: z.string().min(1).max(24) }),
  z.strictObject({ action: z.literal('setting'), value: z.number().int().min(-30).max(15) }),
]);
const REQUEST = z.strictObject({ id: z.string().min(1).max(128), channel: z.enum(CHANNELS).default('main'), command: COMMAND });

export type SceneCommand = z.infer<typeof COMMAND>;

/** 从设备实时上报的范围、能力和本机通道表生成服务请求。没有通用的服务调用入口。 */
function serviceFor(item: Placement, channel: Channel, target: HomeEntity, all: HomeEntity[], cmd: SceneCommand) {
  const { domain, controls } = target;
  const flags = controls?.features ?? 0;
  const allowed = (value: number) => {
    const { min, max, step = 1 } = controls ?? {};
    if (min == null || max == null || value < min || value > max || step <= 0) return false;
    const count = (value - min) / step;
    return Math.abs(count - Math.round(count)) < .0001;
  };
  if (domain === 'light') {
    if (cmd.action === 'lightOff') return { service: 'turn_off' };
    if (cmd.action !== 'lightOn' || (cmd.brightness != null && !controls?.dimmable) ||
        (cmd.kelvin != null && !allowed(cmd.kelvin))) return;
    return { service: 'turn_on', data: { brightness_pct: cmd.brightness, color_temp_kelvin: cmd.kelvin } };
  }
  if (domain === 'cover') {
    if (cmd.action === 'stop' && (flags & 8)) return { service: 'stop_cover' };
    if (cmd.action === 'position' && (flags & 4)) {
      if (item.model === 'airer') {
        const limits = travelLimits(item, channel, all);
        if (!limits || cmd.position < limits.min || cmd.position > limits.max) return;
      }
      return { service: 'set_cover_position', data: { position: cmd.position } };
    }
    if (item.model !== 'airer') {
      if (cmd.action === 'open' && (flags & 1)) return { service: 'open_cover' };
      if (cmd.action === 'close' && (flags & 2)) return { service: 'close_cover' };
    }
  }
  if (cmd.action === 'power' && ['humidifier', 'fan', 'switch', 'climate'].includes(domain)) {
    return { service: cmd.on ? 'turn_on' : 'turn_off' };
  }
  if (domain === 'climate') {
    if (cmd.action === 'mode' && (cmd.mode === 'off' || controls?.modes?.includes(cmd.mode)))
      return { service: 'set_hvac_mode', data: { hvac_mode: cmd.mode } };
    if (cmd.action === 'temperature' && controls?.modes?.includes(cmd.mode) && allowed(cmd.temperature))
      return { service: 'set_temperature', data: { hvac_mode: cmd.mode, temperature: cmd.temperature } };
  }
  if (cmd.action === 'preset' && controls?.modes?.includes(cmd.mode)) {
    if (domain === 'humidifier') return { service: 'set_mode', data: { mode: cmd.mode } };
    if (domain === 'fan') return { service: 'set_preset_mode', data: { preset_mode: cmd.mode } };
    const choices = channel === 'gear' ? GEARS : channel === 'fridgeMode' ? COOLING : ZONES;
    if (domain === 'select' && choices.includes(cmd.mode)) return { service: 'select_option', data: { option: cmd.mode } };
  }
  if (domain === 'humidifier' && cmd.action === 'humidity' && allowed(cmd.humidity))
    return { service: 'set_humidity', data: { humidity: cmd.humidity } };
  if (domain === 'fan' && cmd.action === 'speed' && (flags & 1))
    return { service: 'set_percentage', data: { percentage: cmd.percentage } };
  if (domain === 'media_player' && cmd.action === 'volume' && (flags & 4))
    return { service: 'volume_set', data: { volume_level: cmd.volume / 100 } };
  if (domain === 'number' && cmd.action === 'setting' && allowed(cmd.value))
    return { service: 'set_value', data: { value: cmd.value } };
}

export async function sendSceneCommand(body: unknown) {
  const parsed = REQUEST.safeParse(body);
  if (!parsed.success) return { status: 400, message: '操作参数无效' };
  const { id, channel, command } = parsed.data;
  const plan = await readHomePlan();
  const item = plan?.items.find(p => p.id === id);
  const entity = item && controlId(item, channel);
  if (!item || !entity || !/^[a-z_]+\.[a-z0-9_]+$/.test(entity))
    return { status: 403, message: '此设备不支持该操作' };
  const demo = isDemoHome() ? await smartHomeDashboard() : null;
  const { entities } = demo ?? await liveHome();
  const target = entities.find(e => e.id === entity && e.deviceId === item.deviceId);
  if (!isAvailable(target)) return { status: 409, message: '设备状态不可用，请刷新后重试' };
  const call = serviceFor(item, channel, target, entities, command);
  if (!call) return { status: 400, message: '设备不支持该操作或超出设定范围' };
  if (demo) {
    applyDemoControl(target, command);
    await getRepositories().appConfig.upsertJson('demo-house', demo as unknown as JsonValue);
    return { status: 200, message: '演示状态已更新' };
  }
  const { domain } = target;
  const { origin, token } = connection();
  const response = await fetch(origin + '/api/services/' + domain + '/' + call.service, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ entity_id: entity, ...call.data }),
  });
  if (!response.ok) throw new Error('HA 服务调用失败');
  invalidateSmartHome();
  return { status: 200, message: '已发送，以设备回报为准' };
}
