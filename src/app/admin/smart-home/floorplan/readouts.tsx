import { TriangleAlert } from 'lucide-react';

import styles from '@/app/admin/smart-home/floorplan/panel.module.css';
import { value } from '@/app/admin/smart-home/view';
import { isAvailable } from '@/app/utils/scene-controls';

import type { Placement } from '@/app/server/smart-home/floorplan';
import type { HomeEntity } from '@/app/types/smart-home.type';

interface ReadoutsProps {
  item: Placement;
  values: HomeEntity[];
  readOnly: boolean;
}

interface Metric {
  label: string;
  text: string;
  unit?: string;
  warning?: boolean;
}

/** 每个位置对应已有绑定。某个传感器缺少回报时不移动其他读数。 */
export function Readouts({ item, values, readOnly }: ReadoutsProps) {
  const get = (index: number) => values.find(v => v.id === item.readings[index]);
  const primary = get(0);
  const details = isAvailable(primary) ? primary.details : {};
  const list: Metric[] = [];
  const stat = (label: string, raw: unknown, unit?: string, warning = false) => {
    if (typeof raw === 'number' && Number.isFinite(raw)) list.push({ label, text: String(raw), unit, warning });
  };
  function add(label: string, index: number, unit?: string) {
    const e = get(index);
    if (!e) return;
    if (isAvailable(e) && Number.isFinite(Number(e.state)) && e.state)
      stat(label, Number(e.state), unit ?? e.unit);
    else list.push({ label, text: value(e) });
  }
  let alert = '';
  let code = '';
  switch (item.model) {
    case 'humidifier': {
      stat('当前湿度', details.current_humidity, '%');
      const water = values.find(v => v.id === item.channels?.water);
      if (isAvailable(water) && water.state.trim()) {
        const level = Number(water.state);
        stat('水量', level, '%', level === 0);
        if (level === 0) alert = '水量 0%，请检查水箱';
      }
      add('PM2.5', 2);
      const fault = values.find(v => v.id === item.channels?.fault);
      // 水量与故障是独立读数，不能从数字故障码推断缺水。
      if (isAvailable(fault) && !['0', '无故障', 'Normal', 'null'].includes(fault.state)) {
        if (alert) code = '故障码 ' + fault.state;
        else alert = '设备上报故障码 ' + fault.state;
      }
      break;
    }
    case 'purifier': add('PM2.5', 1); add('湿度', 3); add('滤芯寿命', 4); break;
    case 'fridge': add('冷藏实测', 0); add('冷冻实测', 1); add('变温实测', 2); break;
    case 'vent':
      stat('当前室温', details.current_temperature, '°C');
      stat('当前湿度', details.current_humidity, '%');
      if (typeof details.fan_mode === 'string') list.push({ label: '风速', text: details.fan_mode });
      break;
    case 'bathFan': stat('室温', details.current_temperature, '°C'); add('暖风', 2); add('照明', 1); break;
    case 'washer': add('下桶剩余', 2); add('上桶剩余', 3); break;
    case 'wallWasher': add('程序', 1); add('剩余', 2); break;
    case 'dryer': case 'dishwasher': add('剩余', item.model === 'dryer' ? 1 : 2); add('机门', item.model === 'dryer' ? 2 : 1); break;
    case 'rice': add('剩余时间', 1); add('故障', 2); break;
    case 'oven': add('炉温', 1); add('机门', 2); add('剩余时间', 3); break;
    case 'door': add('电池', 1); add('锂电池', 2); break;
    case 'meter': add('温度', 1); add('湿度', 2); add('电池', 3); break;
    case 'computer': add('功率', 1); add('耗电', 2); break;
    case 'hob': add('左灶', 0); add('右灶', 1); break;
    case 'sink': add('出水 TDS', 1); add('入水 TDS', 2); add('滤芯寿命', 3); break;
    case 'occupancy': add('光照', 1); break;
    case 'toilet': if (item.variant === 'smart') { add('着座', 1); add('滤芯寿命', 2); } else add('电量', 1); break;
    case 'panel': add('左键', 0); add('右键', 1); break;
    case 'speaker': add('麦克风静音', 1); add('睡眠模式', 2); break;
  }
  // 访客看得到设定值，但不挂载开关、滑杆或模式按钮。
  if (readOnly) {
    const mode = details.preset_mode ?? details.mode;
    const labels: Record<string, string> = { auto: '自动', normal: '标准', sleep: '睡眠' };
    if (typeof mode === 'string') list.push({ label: '模式', text: labels[mode] ?? mode });
    if (primary?.domain === 'light') stat('色温', details.color_temp_kelvin, 'K');
    if (primary?.domain === 'humidifier') stat('目标湿度', details.humidity, '%');
    if (primary?.domain === 'fan') stat('风速', details.percentage, '%');
    if (typeof details.volume_level === 'number') stat('音量', Math.round(details.volume_level * 100), '%');
    if (item.model === 'vent' && !['heat', 'cool'].includes(primary?.state ?? '')) stat('设定温度', details.temperature, '°C');
    for (const [channel, label] of [
      ['cold', '冷藏设定'], ['freeze', '冷冻设定'], ['zoneMode', '变温区模式'],
      ['exhaust', '换气'], ['gear', '风机档位'], ['lamp', item.model === 'ceiling' ? '氛围灯' : '照明'],
    ] as const) {
      const ref = item.channels?.[channel];
      if (!ref || (channel === 'lamp' && ['bathFan', 'airer'].includes(item.model))) continue;
      add(label, item.readings.indexOf(ref));
    }
  }
  return <>
    {Array.from({ length: Math.ceil(list.length / 3) }, (_, row) => <div key={row} className={styles.metrics}>
      {list.slice(3 * row, 3 * row + 3).map(m => <div key={m.label} data-warning={m.warning}>
        <small>{m.label}</small><b>{m.text}{m.unit && <em>{m.unit}</em>}</b>
      </div>)}
    </div>)}
    {alert && <p className={styles.warning}><TriangleAlert size={15}/>{alert}{code && <small>{code}</small>}</p>}
  </>;
}
