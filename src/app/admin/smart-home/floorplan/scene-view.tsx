'use client';

import { ChevronDown, Maximize, Minimize, Minus, Plus, RotateCcw, Sun } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import styles from '@/app/admin/smart-home/floorplan/plan.module.css';

import type { createStage } from '@/app/admin/smart-home/floorplan/stage';
import type { HomePlan } from '@/app/server/smart-home/floorplan';

/** 两种视图共用渲染生命周期。只读页不传拾取回调，只响应相机手势。 */
export function useFloorplanStage(plan: HomePlan, choose?: Parameters<typeof createStage>[3]) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const markers = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<ReturnType<typeof createStage> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = canvas.current, overlay = markers.current;
    if (!node || !overlay || failed) return;
    let cancelled = false;
    let scene: ReturnType<typeof createStage> | undefined;
    const fail = () => setFailed(true);
    node.addEventListener('webglcontextlost', fail);
    async function boot() {
      try {
        const { createStage } = await import('@/app/admin/smart-home/floorplan/stage');
        if (cancelled) return;
        scene = createStage(node!, overlay!, plan, choose);
        setStage(scene);
      } catch {
        if (!cancelled) fail();
      }
    }
    void boot();
    return () => {
      cancelled = true;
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

interface ViewToolsProps {
  day: boolean;
  setDay: (day: boolean) => void;
  full: boolean;
  toggleFull: () => Promise<void>;
  reset: () => void;
  zoom: (factor: number) => void;
}

export function ViewTools({ day, setDay, full, toggleFull, reset, zoom }: ViewToolsProps) {
  return (
    <div className={styles.tools}>
      <button title="日间补光，仅影响画面" aria-label="日间补光" aria-pressed={day} onClick={() => setDay(!day)}><Sun/></button>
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
