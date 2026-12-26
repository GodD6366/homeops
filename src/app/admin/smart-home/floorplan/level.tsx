'use client';

import { useEffect, useRef, useState } from 'react';

import styles from '@/app/admin/smart-home/floorplan/panel.module.css';

import type { CSSProperties, ReactNode } from 'react';

interface LevelProps {
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  value?: number;
  tone?: 'gold' | 'ice' | 'mint' | 'heat' | 'violet' | 'kelvin';
  prefix?: ReactNode;
  suffix?: ReactNode;
  unknown?: string;
  disabled?: boolean;
  format?: (value: number) => string;
  commit: (value: number) => Promise<void>;
}

/** 轨道保留原生 range 的键盘与读屏行为。一次手势只在松开时提交，取消手势恢复真实读数。 */
export function Level({ label, unit = '%', min = 0, max = 100, step = 1, value, tone = 'ice',
  prefix, suffix, unknown = '—', disabled, format, commit }: LevelProps) {
  const [draft, setDraft] = useState<number>();
  const pending = useRef<number | undefined>(undefined);
  const pointer = useRef<number | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shown = draft ?? value;
  const level = Math.max(min, Math.min(max, shown ?? min));
  const percentage = (level - min) / (max - min) * 100;
  const text = shown == null ? unknown : format ? format(level) : level + unit;
  const isColor = tone === 'kelvin';
  const style = { '--fill': (shown == null ? 0 : percentage) + '%' } as CSSProperties;
  useEffect(() => () => clearTimeout(timer.current), []);
  function end(apply: boolean) {
    clearTimeout(timer.current);
    const next = pending.current;
    pointer.current = undefined;
    pending.current = undefined;
    if (apply && !disabled && next != null && next !== value) {
      void commit(next).finally(() => setDraft(undefined));
    } else if (next != null) setDraft(undefined);
  }
  const contents = <><span>{label}</span><b>{text}</b></>;
  return <div className={styles.row} data-tone={tone} data-dragging={draft != null} style={style}>
    {prefix}
    <div className={styles.track} data-unknown={shown == null}>
      <div className={styles.caption} aria-hidden="true">{contents}</div>
      {isColor ? <div className={styles.spectrum} aria-hidden="true"><i/></div> :
        <div className={styles.paint} aria-hidden="true"><div className={styles.caption}>{contents}</div></div>}
      <input type="range" aria-label={label} aria-valuetext={text} min={min} max={max} step={step}
        value={level} disabled={disabled}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          clearTimeout(timer.current);
          pointer.current = e.pointerId;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onChange={e => {
          const next = e.currentTarget.valueAsNumber;
          pending.current = next;
          setDraft(next);
          if (pointer.current == null) {
            clearTimeout(timer.current);
            timer.current = setTimeout(() => end(true), 300);
          }
        }}
        onPointerUp={e => { if (pointer.current === e.pointerId) end(true); }}
        onPointerCancel={() => end(false)}
        onLostPointerCapture={e => { if (pointer.current === e.pointerId) end(false); }}
        onBlur={() => end(false)}
        onKeyUp={e => { if (e.key !== 'Tab') end(e.key !== 'Escape'); }}/>
    </div>
    {suffix}
  </div>;
}
