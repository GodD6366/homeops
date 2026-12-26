'use client';

import { ArrowUp, CircleHelp, DoorOpen, Eye, Footprints, Hand, Headphones, Info, Lightbulb, LogOut, Maximize, Minimize, Moon, Sun, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import { useSceneCommand } from '@/app/admin/smart-home/floorplan/controls';
import styles from '@/app/admin/smart-home/floorplan/walk.module.css';
import { controlId } from '@/app/utils/scene-controls';

import type { createStage } from '@/app/admin/smart-home/floorplan/stage';
import type { Device } from '@/app/admin/smart-home/floorplan/view';
import type { Interaction, WalkPose } from '@/app/admin/smart-home/floorplan/walk';
import type { SceneCommand } from '@/app/server/smart-home/floorplan-control';
import type { HomePlan } from '@/app/server/smart-home/floorplan';
import type { PointerEvent } from 'react';

interface WalkProps {
  plan: HomePlan;
  stage: ReturnType<typeof createStage>;
  exit: () => void;
  day: boolean;
  toggleDay: () => void;
  full: boolean;
  toggleFull: () => Promise<void>;
  readOnly: boolean;
  paused: boolean;
  devices: Device[];
  inspect: (id: string) => void;
  isStale: boolean;
  refresh: () => Promise<void>;
}

/** 只使用已绑定的主控通道。副灯、晾衣杆等多通道操作留在详情面板。 */
function quickAction(device: Device, canControl: boolean): { label: string; command: SceneCommand } | undefined {
  const { item, primary } = device;
  if (!canControl || !primary || primary.id !== controlId(item, 'main') || primary.deviceId !== item.deviceId) return;
  const { domain, state } = primary;
  if (domain === 'light') {
    if (state === 'on') return { label: '关灯', command: { action: 'lightOff' } };
    if (state === 'off') return { label: '开灯', command: { action: 'lightOn' } };
  }
  if (domain === 'fan' || domain === 'humidifier') {
    if (state === 'on' || state === 'off') {
      return { label: state === 'on' ? '关机' : '开机', command: { action: 'power', on: state === 'off' } };
    }
  }
  if (domain === 'cover' && (item.model === 'curtain' || item.model === 'sheer')) {
    const flags = primary.controls?.features ?? 0;
    if ((state === 'opening' || state === 'closing') && (flags & 8)) return { label: '暂停', command: { action: 'stop' } };
    if (state === 'open' && (flags & 2)) return { label: '合上', command: { action: 'close' } };
    if (state === 'closed' && (flags & 1)) return { label: '拉开', command: { action: 'open' } };
  }
}

function hudStatus({ primary, status }: Device) {
  if (!primary) return status;
  const { brightness, color_temp_kelvin: kelvin, current_temperature: temperature } = primary.details;
  if (primary.domain === 'light' && primary.state === 'on') {
    return ['已开', typeof brightness === 'number' && Math.round(brightness / 2.55) + '%',
      typeof kelvin === 'number' && kelvin + ' K'].filter(Boolean).join(' · ');
  }
  if (primary.domain === 'climate' && typeof temperature === 'number') return status + ' · 室温 ' + temperature + '°C';
  return status;
}

function markerTransform({ x, z, yaw }: WalkPose, radius: number) {
  return `translate(${x * 1000} ${z * 1000}) rotate(${-yaw * 180 / Math.PI}) scale(${radius})`;
}

export function WalkView({ plan, stage, exit, day, toggleDay, full, toggleFull, readOnly, paused,
  devices, isStale, inspect, refresh }: WalkProps) {
  const [pose, setPose] = useState<WalkPose>();
  const marker = useRef<SVGGElement>(null);
  const help = useRef<HTMLDialogElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const radius = Math.max(plan.widthMm, plan.heightMm) * .041;
  const { send, busy, message } = useSceneCommand(refresh);
  const [operation, setOperation] = useState('');
  const canControl = !readOnly && !isStale;
  const act = useEffectEvent((id: string, interaction: Interaction) => {
    const device = devices.find(d => d.item.id === id);
    if (!device || paused) return;
    const action = quickAction(device, canControl);
    if (interaction === 'details' || (interaction === 'tap' && !action)) return inspect(id);
    if (!action || busy) return;
    setOperation(device.item.name + ' · ' + action.label);
    void send(id, action.command);
  });
  useEffect(() => {
    // 小地图箭头随帧移动，只有 HUD 显示内容变化时才更新 React 组件。
    let lastHud = '';
    const unsubscribe = stage.walk?.subscribe(next => {
      marker.current?.setAttribute('transform', markerTransform(next, radius));
      const { room, preview, following, target } = next;
      const hud = [room, preview, following, target?.id, target?.distance.toFixed(1), target?.door?.status].join('|');
      if (hud === lastHud) return;
      lastHud = hud;
      setPose(next);
    });
    const unbind = stage.walk?.onAction((id, interaction) => act(id, interaction));
    return () => { unsubscribe?.(); unbind?.(); };
  }, [stage, radius]);
  useEffect(() => {
    if (!operation || busy) return;
    const timer = window.setTimeout(() => setOperation(''), message ? 5000 : 1800);
    return () => window.clearTimeout(timer);
  }, [operation, busy, message]);
  // 锁定鼠标时也能用问号打开帮助。查看帮助和设备详情期间统一暂停游戏输入。
  useEffect(() => {
    stage.walk?.pause(paused || helpOpen);
    if (helpOpen) help.current?.showModal();
  }, [stage, paused, helpOpen]);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!help.current || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '?' || event.key === '？' || event.key === '/') {
        event.preventDefault();
        if (help.current.open) help.current.close();
        else setHelpOpen(true);
      } else if (help.current.open && event.code === 'KeyV') {
        stage.walk?.toggle();
        help.current.close();
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [stage]);
  function steer(e: PointerEvent<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { left, top, width } = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - left - width / 2, y = e.clientY - top - width / 2;
    const scale = Math.max(width * .3, Math.hypot(x, y));
    e.currentTarget.style.setProperty('--dx', x / scale * 30 + 'px');
    e.currentTarget.style.setProperty('--dy', y / scale * 30 + 'px');
    stage.walk?.stick(x / scale, -y / scale);
  }
  const target = pose?.target && devices.find(d => d.item.id === pose.target?.id);
  const action = target && quickAction(target, canControl);
  const door = pose?.target?.door;
  const label = door ? door.open ? '关门' : '开门' : action?.label;
  const Icon = door ? DoorOpen : target?.primary?.domain === 'light' ? Lightbulb : Info;
  if (pose?.preview) return <div className={styles.hud} data-model-preview="" role="region" aria-label="角色模型预览">
    <div className={styles.studioTitle}>角色<small>拖动旋转</small></div>
    <div className={styles.studioTools}>
      <button onClick={() => stage.walk?.wave()}><Hand/>挥手</button>
      <button onClick={() => stage.walk?.viewModel(false)}><Footprints/>返回游戏模式</button>
    </div>
  </div>;
  return <div className={styles.hud} data-paused={paused}>
    <button className={styles.identity} disabled={!pose || paused} aria-label="查看角色 3D 模型"
      onClick={() => stage.walk?.viewModel(true)}>
      <Headphones/>
      <span><strong>{pose?.room || '游戏模式'}</strong><small>{pose?.following ? '第三人称' : '第一人称'}{readOnly ? ' · 只读' : ' · 3D'}</small></span>
    </button>
    <div className={styles.actions}>
      <button aria-label="日间模式" aria-pressed={day} title={day ? "切换夜景" : "切换日景"} onClick={toggleDay}>{day ? <Sun/> : <Moon/>}</button>
      <button className={styles.fullscreen} aria-label={full ? '退出全屏' : '全屏'} onClick={event => {
        event.currentTarget.blur();
        void (!full && stage.walk ? stage.walk.enterFull(toggleFull) : toggleFull());
      }}>{full ? <Minimize/> : <Maximize/>}</button>
      <button onClick={exit} aria-label="退出游戏模式"><LogOut/>退出</button>
    </div>
    {pose ? <>
      <svg className={styles.map} viewBox={`0 0 ${plan.widthMm} ${plan.heightMm}`} aria-label="角色的位置和朝向">
        <polygon points={plan.outline.join(' ')} fill="#dee7ff33"/>
        {plan.walls.map((w, i) => <line key={i} x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2} stroke="#f7faff" strokeWidth={135}/>)}
        <g ref={marker} transform={markerTransform(pose, radius)}>
          <path d="M0 -2 L1.8 -4 H-1.8Z" fill="#ffd57c" opacity=".65"/>
          <path d="M0 -1.6 L1 1 L0 .6 L-1 1Z" fill="#ffcd56" stroke="#55311c" strokeWidth=".16"/>
        </g>
      </svg>
      {!paused && <>
        <div className={styles.aim} data-hit={!!door || !!target}/>
        {(door || target) && pose.target && <section className={styles.target} aria-label="准星设备信息">
          <div className={styles.summary}>
            <Icon size={19}/>
            <div><strong>{door?.name ?? target?.item.name}</strong>
              <small>{door?.status ?? (target && <>{isStale && '上次 · '}{hudStatus(target)}</>)}</small></div>
            <span>{pose.target.distance.toFixed(1)} m</span>
          </div>
          <div className={styles.mouseHint}>
            {label && <span>左键 {busy && !door ? '发送中…' : label}</span>}
            {!door && <span>右键 详情</span>}
          </div>
          <div className={styles.options}>
            {label && <button disabled={!door && busy} onClick={() => stage.walk?.interact()}>
              {!door && busy ? '发送中…' : label}
            </button>}
            {target && <button onClick={() => stage.walk?.interact(target.item.id, 'details')}>详情</button>}
          </div>
        </section>}
        {operation && <div role="status" className={styles.feedback}>
          {operation} · {busy ? '发送中…' : message || '指令已发送'}
        </div>}
        <div className={styles.stick} aria-label="拖动摇杆行走" onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId);
          steer(e);
        }} onPointerMove={steer} onLostPointerCapture={e => {
          e.currentTarget.style.removeProperty('--dx');
          e.currentTarget.style.removeProperty('--dy');
          stage.walk?.stick(0, 0);
        }}><span/></div>
        <button className={styles.jump} aria-label="跳跃" onClick={() => stage.walk?.jump()}><ArrowUp/></button>
        <button className={styles.help} aria-label="操作帮助" aria-haspopup="dialog" aria-keyshortcuts="?"
          onClick={event => {
            event.currentTarget.blur();
            setHelpOpen(true);
          }}><CircleHelp/></button>
        <dialog ref={help} className={styles.guide} aria-label="操作帮助" onClose={() => setHelpOpen(false)}
          onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
          <div>
            <header><strong>操作帮助</strong><button aria-label="关闭帮助" onClick={() => help.current?.close()}><X/></button></header>
            <dl className={styles.keyboard}>
              <dt>移动</dt><dd>W A S D</dd>
              <dt>环顾</dt><dd>{full ? '移动鼠标' : '拖动鼠标'}</dd>
              <dt>跳跃</dt><dd>空格</dd>
              <dt>{readOnly ? '开关门' : '操作设备或门'}</dt><dd>左键</dd>
              <dt>设备详情</dt><dd>右键</dd>
              <dt>切换视角</dt><dd>V</dd>
              <dt>操作帮助</dt><dd>?</dd>
              {full && <><dt>退出全屏</dt><dd>Esc</dd></>}
            </dl>
            <dl className={styles.touch}>
              <dt>移动</dt><dd>拖动摇杆</dd>
              <dt>环顾</dt><dd>滑动画面</dd>
              <dt>跳跃</dt><dd>轻点上箭头</dd>
              <dt>查看设备</dt><dd>轻点设备</dd>
            </dl>
            <button className={styles.switchView} onClick={() => {
              stage.walk?.toggle();
              help.current?.close();
            }}>
              {pose.following ? <><Eye/>切换到第一人称</> : <><Footprints/>切换到第三人称</>}
            </button>
          </div>
        </dialog>
      </>}
    </> : <div className={styles.hint}>未找到可站立的空地，请退出游戏模式</div>}
  </div>;
}
