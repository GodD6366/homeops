'use client';

import { Check, Minus, Move, Plus, RotateCcw, RotateCw, Undo2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { DEFAULT_LAYERS } from '@/app/admin/smart-home/floorplan/map-layers';
import styles from '@/app/admin/smart-home/floorplan/placement-editor.module.css';
import planStyles from '@/app/admin/smart-home/floorplan/plan.module.css';
import { savePlacements } from '@/app/admin/smart-home/floorplan/save-placements';
import { SceneTheme, useFloorplanStage } from '@/app/admin/smart-home/floorplan/scene-view';
import { useTheme } from '@/app/components/ThemeProvider';

import type { HomePlan } from '@/app/server/smart-home/floorplan';
import type { DevicePose } from '@/app/server/smart-home/placement';

const PLAN = '/admin/smart-home/floorplan';
const pose = ({ x, z, base, yaw }: DevicePose) => ({ x, z, base, yaw });
const clamp = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));

interface EditorProps { plan: HomePlan }

/** 使用独立的编辑场景，不挂载设备控制、游戏输入或实时状态订阅。 */
export function PlacementEditor({ plan }: EditorProps) {
  const router = useRouter();
  const day = useTheme().resolved === 'light';
  const { canvas, markers, stage, failed } = useFloorplanStage(plan);
  const handle = useRef<HTMLButtonElement>(null);
  const devices = useMemo(() => plan.items.filter(i => i.name), [plan]);
  const [id, select] = useState(devices[0]?.id ?? '');
  const [changes, setChanges] = useState<Map<string, DevicePose>>(new Map());
  const [top, setTop] = useState(true);
  const [ceiling, setCeiling] = useState(false);
  const [draft, setDraft] = useState<{ key: keyof DevicePose; value: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const item = devices.find(i => i.id === id);
  const current = changes.get(id) ?? item;
  const fields = [
    ['x', '横向 X', 0, plan.widthMm], ['z', '纵向 Z', 0, plan.heightMm],
    ['base', '离地高度', 0, 2620], ['yaw', '朝向 °', -360, 360],
  ] as const;

  function change(key: string, next: DevicePose) {
    const original = devices.find(i => i.id === key);
    if (!original || busy) return;
    stage?.previewPlacement(key, next);
    setChanges(old => {
      const result = new Map(old);
      if (fields.every(([field]) => next[field] === original[field])) result.delete(key);
      else result.set(key, pose(next));
      return result;
    });
    setError('');
  }
  useLayoutEffect(() => {
    stage?.editorHandle(handle.current ?? undefined);
    return () => stage?.editorHandle();
  }, [stage]);
  useLayoutEffect(() => {
    stage?.update(id, '', { states: new Map(), effects: new Map(), drops: new Map() }, day,
      { ...DEFAULT_LAYERS, hidePins: true, effects: false, ceiling });
  }, [stage, id, ceiling, day]);
  useLayoutEffect(() => { stage?.focus(-1, top); }, [stage, top]);
  useEffect(() => {
    if (!changes.size || busy) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changes.size, busy]);
  const begin = useEffectEvent((e: PointerEvent) => {
    if (!stage || busy || !e.isPrimary || e.button) return;
    const key = e.currentTarget === handle.current ? id : stage.deviceAt(e);
    const original = devices.find(i => i.id === key);
    const start = stage.groundPoint(e);
    if (!key || !original || !start) return;
    setDraft(undefined);
    select(key);
    return { key, start, initial: pose(changes.get(key) ?? original), pointer: e.pointerId };
  });
  const move = useEffectEvent((key: string, next: DevicePose) => change(key, next));
  useEffect(() => {
    const surface = canvas.current, grip = handle.current;
    if (!stage || !surface || !grip) return;
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    let drag: ReturnType<typeof begin>;
    let frame = 0;
    let pending: PointerEvent | undefined;
    function down(e: PointerEvent) {
      if (drag) return;
      drag = begin(e);
      if (!drag) return;
      e.stopImmediatePropagation();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    }
    function slide(e: PointerEvent) {
      if (!drag || e.pointerId !== drag.pointer) return;
      pending = e;
      if (!frame) frame = requestAnimationFrame(flush);
    }
    function flush() {
      frame = 0;
      const e = pending;
      pending = undefined;
      if (!drag || !e) return;
      const end = stage?.groundPoint(e);
      if (!end) return;
      const { key, start, initial } = drag;
      move(key, { ...initial,
        x: clamp(initial.x + (end.x - start.x) * 1000, plan.widthMm),
        z: clamp(initial.z + (end.z - start.z) * 1000, plan.heightMm),
      });
    }
    function stop(e: PointerEvent) {
      if (drag?.pointer !== e.pointerId) return;
      cancelAnimationFrame(frame);
      flush();
      drag = undefined;
    }
    for (const element of [surface, grip] as HTMLElement[]) {
      element.addEventListener('pointerdown', down, options);
      element.addEventListener('pointermove', slide, options);
      element.addEventListener('lostpointercapture', stop, options);
      element.addEventListener('pointercancel', stop, options);
    }
    return () => {
      cancelAnimationFrame(frame);
      events.abort();
    };
  }, [stage, canvas, plan]);
  function cancel() {
    if (!busy && (!changes.size || window.confirm('放弃本次未保存的位置和朝向调整？'))) router.replace(PLAN);
  }
  async function save() {
    if (busy || !changes.size) return;
    setBusy(true);
    try {
      const message = await savePlacements(devices.flatMap(device => {
        const after = changes.get(device.id);
        return after ? [{ id: device.id, before: pose(device), after }] : [];
      }));
      if (!message) {
        router.replace(PLAN);
        return;
      }
      setError(message);
    } catch {
      setError('保存失败，请检查连接后重试');
    }
    setBusy(false);
  }
  if (!item || !current || failed) return <div className="p-6">
    {failed ? '当前浏览器无法显示 3D 户型' : '暂无可编辑设备'}　<a href={PLAN}>返回户型图</a>
  </div>;
  return <section className={styles.editor} data-floorplan="" aria-label="编辑户型">
    <div className={planStyles.stage + ' ' + styles.scene} data-day={day}>
      <canvas ref={canvas} aria-label="拖动设备移动，拖动空白处调整视角"/>
      <div ref={markers} data-layer="none" hidden/>
      <button ref={handle} className={styles.handle} aria-label="拖动选中设备" disabled={busy} hidden={!stage}><Move size={19}/></button>
      <div className={styles.tools}>
        <button aria-pressed={top} onClick={() => setTop(true)}>俯视</button>
        <button aria-pressed={!top} onClick={() => setTop(false)}>3D</button>
        <button aria-pressed={ceiling} onClick={() => setCeiling(!ceiling)}>顶灯</button>
        <button aria-label="放大" onClick={() => stage?.zoom(1.25)}><Plus size={16}/></button>
        <button aria-label="缩小" onClick={() => stage?.zoom(.8)}><Minus size={16}/></button>
      </div>
    </div>
    <form className={styles.panel} onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset disabled={busy || !stage}>
        <header><h2>编辑模式</h2><SceneTheme/><span>{changes.size ? changes.size + ' 项未保存' : '设备布局'}</span></header>
        <select aria-label="选择设备" value={id} onChange={event => select(event.target.value)}>
          {devices.map(device => <option key={device.id} value={device.id}>
            {changes.has(device.id) ? '● ' : ''}{device.zone} · {device.name}
          </option>)}
        </select>
        <p>拖动设备或蓝色手柄移动，箭头指向正面。位置单位为毫米。</p>
        <div className={styles.fields}>
          {fields.map(([key, label, min, max]) => <label key={key}>{label}
            <input type="number" required min={min} max={max} value={draft?.key === key ? draft.value : current[key]}
              onBlur={() => setDraft(undefined)}
              onChange={e => {
                const value = e.target.valueAsNumber;
                setDraft({ key, value: e.target.value });
                if (Number.isInteger(value) && value >= min && value <= max) change(id, { ...pose(current), [key]: value });
              }}/>
          </label>)}
        </div>
        <div className={styles.row}>
          {[-90, 90].map(angle => <button key={angle} type="button"
            onClick={() => change(id, { ...pose(current), yaw: (current.yaw + angle) % 360 })}>
            {angle < 0 ? <RotateCw size={16}/> : <RotateCcw size={16}/>}{angle < 0 ? '右转' : '左转'} 90°
          </button>)}
          <button type="button" disabled={!changes.has(id)} onClick={() => change(id, pose(item))}><Undo2 size={16}/>还原</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className={styles.row}>
          <button type="button" onClick={cancel}>取消</button>
          <button className={styles.save} disabled={!changes.size}><Check size={16}/>{busy ? '保存中…' : '保存布局'}</button>
        </div>
      </fieldset>
    </form>
  </section>;
}
