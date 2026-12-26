'use client';

import { ArrowDownToLine, ArrowUpToLine, Fan, Lightbulb, LightbulbOff, Pause, Power, Volume2 } from 'lucide-react';
import { useRef, useState } from 'react';

import { Level } from '@/app/admin/smart-home/floorplan/level';
import styles from '@/app/admin/smart-home/floorplan/panel.module.css';
import { controlId, isAvailable, travelLimits } from '@/app/utils/scene-controls';

import type { Placement } from '@/app/server/smart-home/floorplan';
import type { SceneCommand } from '@/app/server/smart-home/floorplan-control';
import type { HomeEntity } from '@/app/types/smart-home.type';
import type { Channel } from '@/app/utils/scene-controls';

interface ControlsProps {
  item: Placement;
  values: HomeEntity[];
  refresh: () => Promise<void>;
}

const MODES: Record<string, string> = {
  cool: '制冷', heat: '制热', dry: '除湿', fan_only: '送风', auto: '自动', sleep: '睡眠', normal: '标准',
};
const num = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? n : undefined;

interface ModeProps {
  label: string;
  options?: string[];
  selected: unknown;
  disabled: boolean;
  change: (value: string) => void;
}

function Modes({ label, options, selected, change, disabled }: ModeProps) {
  if (!options?.length) return null;
  return <div className={styles.modes} role="group" aria-label={label}>
    {options.map(key => <button key={key} type="button" disabled={disabled} aria-pressed={key === selected}
      onClick={() => { if (key !== selected) change(key); }}>{MODES[key] ?? key}</button>)}
  </div>;
}

/** 只从事件回调发送指令。暂停可以打断等待中的操作，旧请求不能覆盖新状态。 */
export function useSceneCommand(refresh: ControlsProps['refresh']) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const pending = useRef(0);
  const serial = useRef(0);
  async function send(id: string, command: SceneCommand, channel: Channel = 'main') {
    if (pending.current && command.action !== 'stop') return;
    const request = ++serial.current;
    pending.current = request;
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch('/api/smart-home', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(18000),
        headers: { 'Content-Type': 'application/json', 'X-HomeOps-View': 'floorplan' },
        body: JSON.stringify({ id, channel, command }),
      });
      const result = await res.json();
      if (pending.current !== request) return;
      if (!res.ok || !result.success) {
        setMessage(result.data?.message || '操作未确认，请刷新后核对状态');
        return;
      }
      await refresh();
    } catch {
      if (pending.current === request) setMessage('连接中断，请先核对设备状态');
    } finally {
      if (pending.current === request) {
        pending.current = 0;
        setBusy(false);
      }
    }
  }
  return { send, busy, message };
}

export function Controls({ item, values, refresh }: ControlsProps) {
  const { send: dispatch, busy, message } = useSceneCommand(refresh);
  const send = (command: SceneCommand, channel?: Channel) => dispatch(item.id, command, channel);
  const lookup = (channel: Channel) => values.find(v => v.id === controlId(item, channel));
  const main = lookup('main');
  const lamp = lookup('lamp');
  function power(entity: HomeEntity, channel: Channel = 'main') {
    const on = entity.state !== 'off';
    const light = entity.domain === 'light';
    const Icon = light ? on ? Lightbulb : LightbulbOff : Power;
    const label = light ? on ? '关灯' : '开灯' : on ? '关机' : '开机';
    return <button className={styles.power} aria-label={label} title={label} aria-pressed={on} disabled={busy}
      onClick={() => void send(light ? { action: on ? 'lightOff' : 'lightOn' } : { action: 'power', on: !on }, channel)}>
      <Icon size={21} strokeWidth={2.2}/>
    </button>;
  }
  function lighting(entity: HomeEntity, channel: Channel) {
    const on = entity.state === 'on';
    const { dimmable, min, max } = entity.controls ?? {};
    const brightness = num(entity.details.brightness);
    const kelvin = num(entity.details.color_temp_kelvin);
    const label = channel === 'main' ? '亮度' : item.model === 'ceiling' ? '氛围灯' : '照明';
    return <>
      {dimmable ? <Level tone="gold" label={label} prefix={power(entity, channel)} disabled={busy}
        value={!on ? 0 : brightness == null ? undefined : Math.max(1, Math.round(brightness / 2.55))}
        format={n => n === 0 ? '关' : n + '%'} unknown="开"
        commit={n => send(n === 0 ? { action: 'lightOff' } : { action: 'lightOn', brightness: n }, channel)}/>
        : <button className={styles.toggle} aria-pressed={on} disabled={busy}
          onClick={() => void send({ action: on ? 'lightOff' : 'lightOn' }, channel)}>
          <Lightbulb size={17}/>{label} · {on ? '开' : '关'}</button>}
      {min != null && max != null && max > min && <Level tone="kelvin" label="色温" unit=" K"
        min={min} max={max} step={50} value={on ? kelvin : undefined} unknown={on ? '—' : '调节即开灯'} disabled={busy}
        commit={n => send({ action: 'lightOn', kelvin: n }, channel)}/>}
    </>;
  }
  function moving(channel: 'main' | 'rod2', label: string) {
    const device = lookup(channel);
    if (!isAvailable(device)) return <small>{label}暂不可用</small>;
    const rack = item.model === 'airer';
    const limits = rack ? travelLimits(item, channel, values) : { min: 0, max: 100, up: 100, down: 0 };
    const flags = device.controls?.features ?? 0;
    const stop = (flags & 8) !== 0 && <button className={styles.stop} aria-label={label + '暂停'}
      onClick={() => void send({ action: 'stop' }, channel)}><Pause size={17}/>{!rack && '暂停'}</button>;
    const set = (position: number) => send({ action: 'position', position }, channel);
    return <>
      {limits && (flags & 4) !== 0 ? <Level label={label} value={num(device.details.current_position)}
        min={limits.min} max={limits.max} tone="violet" commit={set} disabled={busy}
        prefix={rack && <button aria-label={label + '升到顶'} disabled={busy} onClick={() => set(limits.up)}>
          <ArrowUpToLine size={18}/></button>}
        suffix={rack && <><button aria-label={label + '降到底'} disabled={busy} onClick={() => set(limits.down)}>
          <ArrowDownToLine size={18}/></button>{stop}</>}/> :
        rack && <div className={styles.modes}><small>{label}限位未上报</small>{stop}</div>}
      {!rack && <div className={styles.modes}>
        <button disabled={busy || !(flags & 1)} onClick={() => void send({ action: 'open' })}>全开</button>
        {stop}
        <button disabled={busy || !(flags & 2)} onClick={() => void send({ action: 'close' })}>全关</button>
      </div>}
    </>;
  }
  function selector(channel: Channel, label: string) {
    const entity = lookup(channel);
    if (!isAvailable(entity)) return null;
    return <Modes disabled={busy} label={label} options={entity.controls?.modes} selected={entity.state}
      change={mode => void send({ action: 'preset', mode }, channel)}/>;
  }
  function appliance() {
    if (!isAvailable(main)) return null;
    const { domain, state, details, controls } = main;
    const { min, max, step, modes, features = 0 } = controls ?? {};
    if (domain === 'light') return lighting(main, 'main');
    if (domain === 'cover') return moving('main', '开度');
    if (domain === 'climate') {
      const adjustable = state === 'cool' || state === 'heat';
      return <>
        {adjustable && min != null && max != null && min < max ?
          <Level tone={state === 'heat' ? 'heat' : 'ice'} prefix={power(main)} label="设定温度"
            unit="°C" min={Math.max(16, min)} max={Math.min(31, max)} step={step ?? .5}
            value={num(details.temperature)} disabled={busy}
            commit={temperature => send({ action: 'temperature', mode: state, temperature })}/> :
          <div className={styles.row} data-tone="ice">{power(main)}
            <span className={styles.powerText}>{state === 'off' ? '开机' : MODES[state] ?? state}</span>
            {state === 'off' && num(details.temperature) != null && <small>设定 {details.temperature}°C</small>}
          </div>}
        <Modes disabled={busy} label="空调模式" options={modes} selected={state} change={mode => {
          if (mode === 'cool' || mode === 'heat' || mode === 'dry' || mode === 'fan_only') void send({ action: 'mode', mode });
        }}/>
      </>;
    }
    if (domain === 'humidifier') return <>
      {min != null && max != null && max > min ? <Level tone="ice" label="目标湿度" prefix={power(main)}
        min={min} max={max} step={step} value={num(details.humidity)} disabled={busy}
        commit={humidity => send({ action: 'humidity', humidity })}/> : power(main)}
      <Modes disabled={busy} label="加湿模式" options={modes} selected={details.mode} change={mode => void send({ action: 'preset', mode })}/>
    </>;
    if (domain === 'fan') {
      const levels = Math.max(1, Math.round(100 / (step || 1)));
      const speed = num(details.percentage);
      return <>
        {(features & 1) !== 0 ? <Level tone="mint" label="风速" prefix={power(main)}
          value={state === 'off' ? 0 : speed == null ? undefined : Math.round(speed * levels / 100)} max={levels}
          format={n => !n ? '关' : levels <= 10 ? n + ' 档' : Math.round(n * 100 / levels) + '%'} disabled={busy}
          commit={n => send(!n ? { action: 'power', on: false } :
            { action: 'speed', percentage: Math.round(n * 100 / levels) })}/> : power(main)}
        <Modes disabled={busy} label="净化模式" options={modes} selected={details.preset_mode} change={mode => void send({ action: 'preset', mode })}/>
      </>;
    }
    if (domain === 'media_player' && (features & 4)) {
      const volume = num(details.volume_level);
      return <Level tone="violet" label="音量" prefix={<Volume2 size={20}/>} disabled={busy}
        value={volume == null ? undefined : Math.round(volume * 100)}
        commit={value => send({ action: 'volume', volume: value })}/>;
    }
  }
  function toggle(channel: Channel, label: string) {
    const entity = lookup(channel);
    if (!isAvailable(entity)) return null;
    const on = entity.state === 'on';
    return <button className={styles.toggle} aria-pressed={on} disabled={busy}
      onClick={() => void send({ action: 'power', on: !on }, channel)}>
      <Fan size={17}/>{label} · {on ? '开' : '关'}</button>;
  }
  return <div className={styles.controls} aria-busy={busy}>
    {item.model === 'fridge' ? <>
      {(['cold', 'freeze'] as const).map(channel => {
        const entity = lookup(channel);
        const { min, max, step } = entity?.controls ?? {};
        if (!isAvailable(entity) || min == null || max == null || min >= max || !Number.isFinite(Number(entity.state))) return null;
        return <Level key={channel} tone="ice" label={channel === 'cold' ? '冷藏设定' : '冷冻设定'}
          value={Number(entity.state)} unit="°C" min={min} max={max} step={step} disabled={busy}
          commit={value => send({ action: 'setting', value }, channel)}/>;
      })}
      {selector('fridgeMode', '冰箱模式')}
      {selector('zoneMode', '变温区模式')}
    </> : item.model === 'airer' ? <>
      {moving('main', item.variant === 'dual' ? '晾杆 1' : '晾杆')}
      {item.variant === 'dual' && moving('rod2', '晾杆 2')}
    </> : item.model === 'hood' ? <>
      {toggle('main', '油烟机')}
      {selector('gear', '风机档位')}
    </> : item.model === 'bathFan' ? toggle('exhaust', '换气') : appliance()}
    {isAvailable(lamp) && lighting(lamp, 'lamp')}
    {(busy || message) && <small role="status">{busy ? '正在发送…' : message}</small>}
  </div>;
}
