'use client';

import { ChevronDown, Maximize, Minimize, Minus, Monitor, Moon, Plus, RotateCcw, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import styles from '@/app/admin/smart-home/floorplan/plan.module.css';
import { useTheme } from '@/app/components/ThemeProvider';

import type { createStage, PickDevice } from '@/app/admin/smart-home/floorplan/stage';
import type { HomePlan } from '@/app/server/smart-home/floorplan';

/** 两种视图共用渲染生命周期。只读页不传拾取回调，只响应相机手势。 */
export function useFloorplanStage(plan: HomePlan, choose?: PickDevice) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const markers = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<ReturnType<typeof createStage> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = canvas.current, overlay = markers.current;
    if (!node || !overlay || failed) return;
    const controller = new AbortController();
    let scene: ReturnType<typeof createStage> | undefined;
    const fail = () => setFailed(true);
    node.addEventListener('webglcontextlost', fail);
    async function boot() {
      try {
        const { createStage, makeApartment } = await import('@/app/admin/smart-home/floorplan/stage');
        if (controller.signal.aborted) return;
        const apartment = await makeApartment(plan, controller.signal);
        if (controller.signal.aborted) return;
        scene = createStage(node!, overlay!, plan, apartment, choose);
        setStage(scene);
      } catch {
        if (!controller.signal.aborted) fail();
      }
    }
    void boot();
    return () => {
      controller.abort();
      node.removeEventListener('webglcontextlost', fail);
      setStage(null);
      scene?.dispose();
    };
  }, [plan, failed, choose]);
  return { canvas, markers, stage, failed };
}

interface RoomPickerProps {
  plan: HomePlan;
  activeZone: number;
  expanded: boolean;
  toggle: () => void;
  jump: (index: number) => void;
}

export function RoomPicker({ plan, activeZone, expanded, toggle, jump }: RoomPickerProps) {
  const rooms = ['全屋', ...plan.zones.map(p => p.name)];
  return (
    <nav className={styles.zones} aria-label="切换户型视角">
      <button className={styles.roomPicker} onClick={toggle} aria-expanded={expanded}>
        {rooms[activeZone + 1]}<ChevronDown size={14}/>
      </button>
      <div data-open={expanded}>{rooms.map((label, i) => (
        <button key={label} aria-pressed={activeZone === i - 1} onClick={() => jump(i - 1)}>{label}</button>
      ))}</div>
    </nav>
  );
}

/** 原生选择器留在画布内，全屏和顶层浮层中也能打开。 */
export function SceneTheme() {
  const { mode, setMode } = useTheme();
  const Icon = mode === 'system' ? Monitor : mode === 'dark' ? Moon : Sun;
  return <label className={styles.sceneTheme} title="切换主题">
    <Icon size={17} aria-hidden="true"/>
    <select aria-label="户型图主题" value={mode} onKeyDown={event => event.stopPropagation()}
      onChange={event => {
        const next = event.currentTarget.value;
        if (next === 'system' || next === 'dark' || next === 'light') setMode(next);
      }}>
      <option value="system">自动（跟随系统）</option>
      <option value="dark">深色</option>
      <option value="light">浅色</option>
    </select>
  </label>;
}

interface ViewToolsProps {
  full: boolean;
  toggleFull: () => Promise<void>;
  reset: () => void;
  zoom: (factor: number) => void;
}

export function ViewTools({ full, toggleFull, reset, zoom }: ViewToolsProps) {
  return (
    <div className={styles.tools}>
      <SceneTheme/>
      <button title={full ? '退出全屏' : '全屏'} aria-label={full ? '退出全屏' : '全屏'}
        aria-pressed={full} onClick={() => void toggleFull()}>{full ? <Minimize/> : <Maximize/>}</button>
      <button title="复位视角" aria-label="复位视角"
        onClick={reset}><RotateCcw/></button>
      <button title="缩小" aria-label="缩小" onClick={() => zoom(.8)}><Minus/></button>
      <button title="放大" aria-label="放大" onClick={() => zoom(1.25)}><Plus/></button>
    </div>
  );
}

export function FlatPlan({ plan }: { plan: HomePlan }) {
  return (
    <svg viewBox={`0 0 ${plan.widthMm} ${plan.heightMm}`} width="100%">
      {plan.rooms.map(room => <polygon key={room.name} points={room.poly.join(' ')} fill="#2c355b"/>)}
      {plan.walls.map((wall, i) => <line key={i} x1={wall.x1} x2={wall.x2} y1={wall.y1} y2={wall.y2} strokeWidth={115} stroke="#8698cf"/>)}
    </svg>
  );
}
