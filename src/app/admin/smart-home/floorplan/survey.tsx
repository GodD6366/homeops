'use client';

import { ChevronLeft, ChevronRight, Images, X, ZoomIn, ZoomOut } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';

import { planRequest } from '@/app/admin/smart-home/floorplan/plan-request';
import styles from '@/app/admin/smart-home/floorplan/plan.module.css';

import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import type { HomePlan, Survey } from '@/app/server/smart-home/floorplan';

type Route = Survey['routes'][number];

interface ChainProps {
  lengths: number[];
  base: number;
  side: 1 | -1;
  vertical?: boolean;
}

/** 标签中心跟随图纸轴线。窄段文字向外错开。 */
function Chain({ lengths, base, side, vertical }: ChainProps) {
  const ticks = [0];
  for (const length of lengths) ticks.push(ticks[ticks.length - 1] + length);
  const total = ticks[ticks.length - 1];
  const bar = side * 580, outer = side * 1210;
  return (
    <g transform={vertical ? 'translate(' + base + ' 0) rotate(90)' : 'translate(0 ' + base + ')'}>
      <path d={`M0 ${bar}H${total}M0 ${outer}H${total}`}/>
      {ticks.map((x, i) => {
        const edge = !i || i === ticks.length - 1;
        return <path key={x} d={`M${x} ${side * 135} V${(edge ? outer : bar) + side * 105}
          M${x - 55} ${bar + 72}l110 -144` + (edge ? `M${x - 55} ${outer + 72}l110 -144` : '')}/>;
      })}
      {lengths.map((value, i) => {
        const x = ticks[i] + value / 2;
        return <g key={i}>
          {value < 550 && <path d={`M${x} ${bar}v${side * 190}`}/>}
          <text x={x} y={value < 550 ? side * 895 : bar}>{value}</text>
        </g>;
      })}
      <text className={styles.overall} x={total * (vertical ? .5 : .38)} y={outer}>{total}</text>
    </g>
  );
}

interface DrawingProps {
  drawing: MapLayers;
  plan: HomePlan;
}

export function DrawingLabels({ drawing, plan }: DrawingProps) {
  if (!plan.survey) return null;
  const { dimensions, panels } = plan.survey;
  return <>
    {drawing.dimensions && <svg data-sheet="" className={styles.sheet}
      aria-label="户型图四边标注，单位毫米" viewBox={`0 0 ${plan.widthMm} ${plan.heightMm}`}>
      <Chain lengths={dimensions.top} base={0} side={-1}/>
      <Chain lengths={dimensions.bottom} base={plan.heightMm} side={1}/>
      <Chain lengths={dimensions.left} base={0} side={1} vertical/>
      <Chain lengths={dimensions.right} base={plan.widthMm} side={-1} vertical/>
      {plan.doors.map(({ x1, y1, x2, y2, swing }, i) => {
        if (!swing) return null;
        const radius = Math.hypot(x2 - x1, y2 - y1);
        const x = x1 - (y2 - y1) * swing, z = y1 + (x2 - x1) * swing;
        return <g key={i} opacity=".75">
          <path d={`M${x1} ${y1}L${x} ${z}`}/>
          <path strokeDasharray="4 3" d={`M${x2} ${y2}A${radius} ${radius} 0 0 ${swing > 0 ? 1 : 0} ${x} ${z}`}/>
        </g>;
      })}
    </svg>}
    {drawing.dimensions && plan.rooms.map(room => room.at && <span className={styles.roomTag}
      key={room.name} data-anchor={room.at.join(',')}>{room.name}</span>)}
    {panels.map(panel => {
      if (!drawing[panel.kind] || (drawing.network && panel.controller)) return null;
      const cover = plan.items.find(item => item.id === panel.itemId);
      const [x, z, y] = panel.at;
      return <span key={panel.name} data-circuit={panel.kind}
        data-anchor={[x, z, y + (cover?.height ?? 0) / 2].join(',')} className={styles.boxTag}>{panel.name}</span>;
    })}
  </>;
}

interface PhotoProps {
  route: Route;
  close: () => void;
  token?: string;
}

function Frame({ id, alt, token }: { id: string; alt: string; token?: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    async function load() {
      try {
        const response = await planRequest(token, 'view=survey&frame=' + encodeURIComponent(id), controller.signal);
        if (!response.ok || response.headers.get('content-type') !== 'image/webp') throw new Error();
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, token]);
  if (failed) return <p>照片暂时无法读取</p>;
  if (!src) return <p role="status">正在加载照片…</p>;
  return <Image unoptimized width={1120} height={1120} onError={() => setFailed(true)} src={src} alt={alt}/>;
}

function Photos({ route, close, token }: PhotoProps) {
  const modal = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    modal.current?.showModal();
  }, []);
  function step(by: number) {
    setIndex(i => (i + by + route.frames.length) % route.frames.length);
    setZoom(false);
  }
  return <dialog ref={modal} className={styles.photos} aria-label="施工照片" onClose={close}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'ArrowLeft') step(-1);
      if (event.key === 'ArrowRight') step(1);
    }}>
    <header>
      <b>{route.name}</b>
      <span>日丰施工全景 · {index + 1} / {route.frames.length}</span>
      <button aria-label={zoom ? '缩小照片' : '放大照片'} onClick={() => setZoom(!zoom)}>
        {zoom ? <ZoomOut size={18}/> : <ZoomIn size={18}/>}
      </button>
      <button aria-label="关闭照片" onClick={close}><X size={20}/></button>
    </header>
    <div>
      <button aria-label="上一张" onClick={() => step(-1)}><ChevronLeft/></button>
      <div className={styles.frame} data-zoom={zoom} key={route.frames[index]}>
        <Frame id={route.frames[index]} token={token} alt={route.name + '施工实拍'}/>
      </div>
      <button aria-label="下一张" onClick={() => step(1)}><ChevronRight/></button>
    </div>
    <p>{route.note}</p>
  </dialog>;
}

interface KeyProps extends DrawingProps {
  token?: string;
  id: string;
  select: (id: string) => void;
}

export function DrawingKey({ drawing, plan, id, select, token }: KeyProps) {
  const [photo, setPhoto] = useState(false);
  const routes = plan.survey?.routes.filter(r => drawing[r.kind]) ?? [];
  const route = routes.find(r => r.id === id);
  return <>
    {(drawing.power || drawing.ethernet) && <div className={styles.keyBox}>
      {route ? <>
        <span data-circuit={route.kind}>{route.name}</span>
        {!!route.frames.length && <button onClick={() => setPhoto(true)}><Images size={16}/>实拍</button>}
        <button aria-label="取消选线" onClick={() => select('')}><X size={16}/></button>
        {photo && <Photos key={route.id} route={route} token={token} close={() => setPhoto(false)}/>}
      </> : routes.length ? <>
        <span><i/>可见</span><span><i className={styles.dashes}/>推测</span>
      </> : <span>本区域未标注线路</span>}
      {!route && routes.length > 0 && <select value={id} aria-label="选择线路" onChange={event => select(event.target.value)}>
        <option value="">选线</option>
        {routes.map(r => <option key={r.id} value={r.id}>{r.kind === 'power' ? '电线' : '网线'} · {r.name}</option>)}
      </select>}
    </div>}
    {drawing.dimensions && <small className={styles.caution}>
      <strong>{plan.widthMm} × {plan.heightMm} mm</strong>
    </small>}
  </>;
}
