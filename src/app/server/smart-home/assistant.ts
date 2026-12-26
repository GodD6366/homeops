import { z } from 'zod';

import { homeSettings } from '@/app/server/smart-home/private-site';
import { AIR_MODES, COOLING, GEARS, HUMIDITY_MODES, HVAC, ZONES } from '@/app/utils/scene-controls';

import type { HomeCategory, HomeEntity, HomeTask } from '@/app/types/smart-home.type';

const STATES = z.array(
  z.object({
    entity_id: z.string(),
    attributes: z.record(z.string(), z.unknown()),
    last_updated: z.string(),
    state: z.string(),
  }),
);
const AREAS = z.array(z.object({ area_id: z.string(), name: z.string() }));
const DEVICES = z.array(
  z.object({
    id: z.string(),
    area_id: z.string().nullish(),
    model: z.string().nullish(),
    sw_version: z.string().nullish(),
    name_by_user: z.string().nullish(),
    name: z.string().nullish(),
  }),
);
const ENTITIES = z.array(
  z.object({
    entity_id: z.string(),
    area_id: z.string().nullish(),
    device_id: z.string().nullish(),
  }),
);

export function connection() {
  const settings = homeSettings();
  const url = new URL(settings?.url || '');
  const token = settings?.token;
  if (!token || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('智能家居连接配置不完整');
  }
  return { origin: url.origin, token };
}

/** 只读取区域、设备和实体的关联关系，不传递注册表中的网络标识和凭证。 */
async function registry(trackerIds: string) {
  const { origin, token } = connection();
  const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/api/websocket');
  const results: unknown[] = [];
  const requests = [
    'config/area_registry/list',
    'config/device_registry/list',
    'config/entity_registry/list',
  ];
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('HA 设备目录不可用'));
      ws.onerror = ws.onclose = fail;
      AbortSignal.timeout(12000).onabort = fail;
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
          if (msg.type === 'auth_ok')
            requests.forEach((type, i) => ws.send(JSON.stringify({ type, id: i + 1 })));
          if (msg.type === 'auth_invalid' || msg.success === false) return fail();
          if (msg.type === 'result') {
            results[msg.id - 1] = msg.result;
            if (requests.every((_, i) => results[i])) resolve();
          }
        } catch {
          fail();
        }
      };
    });
    const areas = new Map(AREAS.parse(results[0]).map((a) => [a.area_id, a.name]));
    const devices = new Map(DEVICES.parse(results[1]).map((d) => [d.id, d]));
    const links = new Map(ENTITIES.parse(results[2]).map((e) => [e.entity_id, e]));
    return { areas, devices, links, trackerIds, expires: Date.now() + 300000, origin };
  } finally {
    ws.close();
  }
}
let catalog: Awaited<ReturnType<typeof registry>> | undefined;

export async function haRead(path: string): Promise<unknown> {
  const { origin, token } = connection();
  const res = await fetch(origin + '/api/' + path, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error('HA 读取失败 HTTP ' + res.status);
  return res.json();
}

function classify(domain: string, name: string, unit: string, kind: unknown): HomeCategory {
  if (domain === 'update') return '维护';
  if (domain !== 'sensor') return '设备';
  if (/电表|电费|用电量|耗电量|电功率|用气量|用水量/.test(name) || /^(kWh|Wh|W|kW|CNY)$/.test(unit))
    return '能源';
  if (/电池电量|滤芯|滤网|剩余寿命|剩余时间.*耗材|故障|耗材/.test(name) || kind === 'battery') return '维护';
  if (
    name.length < 70 &&
    !/开机类型|关机类型/.test(name) &&
    (/环境参数|温湿度|水质|TDS|甲醛|湿度|PM2|PM10|二氧化碳|温度$|光照度/.test(name) ||
      /^(temperature|humidity|pm25|pm10|carbon_dioxide|voc|illuminance)$/.test(String(kind)))
  )
    return '环境';
  return '设备';
}

const SAFE_FIELDS = [
  'temperature',
  'current_temperature',
  'current_humidity',
  'hvac_action',
  'fan_mode',
  'current_position',
  'brightness',
  'percentage',
  'battery_level',
  'installed_version',
  'latest_version',
  'device_class',
  'last_triggered',
  'color_temp_kelvin',
  'preset_mode',
  'volume_level',
  'mode',
  'humidity',
];

/** 仅提取设备支持的数值范围和已知模式，避免把任意下拉选项透传到网页。 */
function controlLimits(domain: string, attr: Record<string, unknown>): HomeEntity['controls'] {
  const num = (key: string) => typeof attr[key] === 'number' && Number.isFinite(attr[key]) ? attr[key] : undefined;
  const range = (min: string, max: string, step?: string) =>
    ({ min: num(min), max: num(max), step: step ? num(step) : undefined });
  const modes = (key: string, known: readonly string[]) => {
    const options = attr[key];
    return Array.isArray(options) ? known.filter(s => options.includes(s)) : [];
  };
  const features = num('supported_features');
  switch (domain) {
    case 'light': {
      const colors = modes('supported_color_modes', ['brightness', 'color_temp', 'rgb', 'rgbw', 'rgbww', 'hs', 'xy', 'white']);
      return { dimmable: colors.length > 0, ...(colors.includes('color_temp') ?
        range('min_color_temp_kelvin', 'max_color_temp_kelvin') : {}) };
    }
    case 'humidifier': return { ...range('min_humidity', 'max_humidity', 'target_humidity_step'),
      modes: modes('available_modes', HUMIDITY_MODES) };
    case 'fan': return { features, modes: modes('preset_modes', AIR_MODES), step: num('percentage_step') };
    case 'climate': return { features, ...range('min_temp', 'max_temp', 'target_temp_step'), modes: modes('hvac_modes', HVAC) };
    case 'media_player': case 'cover': return { features };
    case 'number': return range('min', 'max', 'step');
    case 'select': return { modes: modes('options', [...COOLING, ...ZONES, ...GEARS]) };
  }
}

/** 实体全量保留。隐藏自由文本、精确位置和可能含私密内容的原始属性。 */
export async function liveHome() {
  const warnings: string[] = [];
  const { origin } = connection();
  const rows = STATES.parse(await haRead('states'));
  if (!rows.length) throw new Error('HA 未返回实体');
  // 伴侣应用重装或移除会增减追踪实体。只比较实体 ID，位置和在线状态变化不触发目录刷新。
  const trackerIds = rows.map(row => row.entity_id).filter(id => id.startsWith('device_tracker.')).sort().join('\n');
  if (!catalog || catalog.expires < Date.now() || catalog.origin !== origin || catalog.trackerIds !== trackerIds) {
    try {
      catalog = await registry(trackerIds);
    } catch {
      if (catalog?.origin !== origin) catalog = undefined;
      warnings.push('区域与设备目录未刷新，部分房间可能缺失。请检查 HA 账号的目录读取权限。');
    }
  }
  let overrides: Record<string, string> = {};
  try {
    overrides = z.record(z.string(), z.string()).parse(JSON.parse(homeSettings()?.areas || '{}'));
  } catch {
    warnings.push('房间映射格式错误，已采用 HA 原分区。');
  }
  const directory = [...(catalog?.devices.values() ?? [])].map((device) => {
    const name = device.name_by_user || device.name || device.model || '未命名设备';
    const area =
      (Object.hasOwn(overrides, name) && overrides[name]) ||
      catalog?.areas.get(device.area_id || '') ||
      '未分区';
    return { id: device.id, name, area, model: device.model || '', softwareVersion: device.sw_version || undefined };
  });
  const byId = new Map(directory.map((d) => [d.id, d]));
  const entities = rows.map((row): HomeEntity => {
    const { entity_id: id, attributes: attr } = row;
    const domain = id.split('.')[0];
    const link = catalog?.links.get(id);
    const device = byId.get(link?.device_id || '');
    const label = device?.name || '';
    const area =
      (Object.hasOwn(overrides, label) && overrides[label]) ||
      catalog?.areas.get(link?.area_id || '') ||
      device?.area ||
      '未分区';
    const name = String(attr.friendly_name || id)
      .replace(/\s+/g, ' ')
      .trim();
    const unit = String(attr.unit_of_measurement || '');
    const details: HomeEntity['details'] = {};
    for (const key of SAFE_FIELDS) {
      const value = attr[key];
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
        details[key] = value;
    }
    const hidden =
      /^(text|input_text|conversation|notify|persistent_notification)$/.test(domain) ||
      /token|password|密钥|密码|access.key|api.key|地理编码|geocoded.location/i.test(id + ' ' + name);
    return {
      id,
      area,
      device: label,
      deviceId: device?.id || '',
      domain,
      name,
      unit,
      details,
      controls: hidden ? undefined : controlLimits(domain, attr),
      state: hidden && !['unknown', 'unavailable'].includes(row.state) ? '内容已隐藏' : row.state,
      updated: Date.parse(row.last_updated),
      category: classify(domain, name, unit, attr.device_class),
    };
  });
  return {
    directory,
    entities,
    warnings,
    time: Date.now(),
    areas: [...(catalog?.areas.values() ?? [])],
    devices: catalog?.devices.size ?? 0,
  };
}

export function maintenance(e: HomeEntity): HomeTask | undefined {
  const { id, state, name, domain, details } = e;
  const task = (priority: HomeTask['priority'], reason: string, action: string) => ({
    id,
    priority,
    reason,
    action,
  });
  if (domain === 'update' && state === 'on') return task('计划', '有可用更新', '检查版本兼容性后安排升级');
  if (domain === 'todo' && Number(state) > 0) return task('处理', '有未完成事项', '核对待办清单');
  if (
    domain === 'binary_sensor' &&
    state === 'on' &&
    /^(problem|smoke|gas|moisture|battery|safety|carbon_monoxide)$/.test(String(details.device_class))
  ) {
    return task('处理', '传感器告警', '查看设备并确认现场状态');
  }
  if (['unknown', 'unavailable'].includes(state)) {
    if (/^(climate|cover|vacuum|water_heater|lock|fan|humidifier)$/.test(domain)) {
      return task('核实', '设备状态待确认', '检查连接及子设备反馈，当前无法判定是否离线');
    }
    return;
  }
  if (domain !== 'sensor') return;
  if (/电表 应交金额$/.test(name) && Number(state) > 0)
    return task('核实', '电表有应交金额', '对照电力账单确认是否已缴，已缴请勿重复支付');
  if (/门锁.*门状态/.test(name) && /未上锁|假锁|异常/.test(state))
    return task('处理', '门锁状态异常', '核对门锁与门扇状态');
  if (/超标$/.test(name) && /^(真|1|on|true)$/i.test(state))
    return task('处理', '设备上报超标', '检查现场及设备告警');
  const value = Number(state);
  if (e.unit === '%' && state.trim() && value >= 0 && value <= 20) {
    if (/电池电量/.test(name) || details.device_class === 'battery') {
      if (!/机器人|iPhone|iPad/i.test(name))
        return task(value <= 10 ? '处理' : '计划', '电量偏低', '准备更换电池或充电');
    } else if (/剩余寿命|滤芯寿命|滤网寿命/.test(name)) {
      return value === 0
        ? task('核实', '寿命读数为零', '核对设备耗材提示及上次更换记录')
        : task(value <= 10 ? '处理' : '计划', '耗材余量偏低', '提前备好匹配耗材');
    }
  }
  if (
    /故障/.test(name) &&
    !/自检|故障状态）/.test(name) &&
    !/^(0|无|无故障|无异常|正常|No Faults?|null|none|off|false)$/i.test(state) &&
    !/"fault"\s*:\s*\[\s*\]/.test(state)
  ) {
    return task('核实', '设备返回故障字段', '对照厂商提示核实代码含义');
  }
}
