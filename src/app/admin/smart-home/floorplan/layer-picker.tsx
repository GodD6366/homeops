'use client';

import { Cable, Check, Grid2X2, LampCeiling, Layers, MousePointerClick, Network, Ruler, Sofa, Wind, Wifi, X, Zap } from 'lucide-react';

import { DEFAULT_LAYERS, NETWORK_LAYERS } from '@/app/admin/smart-home/floorplan/map-layers';
import styles from '@/app/admin/smart-home/floorplan/plan.module.css';

import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';

const OPTIONS = [
  ['ceiling', '顶灯', LampCeiling], ['effects', '设备动效', Wind],
  ['network', '网络节点', Wifi], ['dimensions', '尺寸', Ruler],
  ['ethernet', '网线', Cable], ['power', '电线', Zap],
] as const;
const FURNITURE = [
  ['full', '完整', '显示全部家具和设备'],
  ['simple', '简洁', '保留床、沙发、桌椅、台面和设备'],
  ['devices', '仅设备', '保留户型和设备'],
] as const;
const PINS = [['controls', '可控制'], ['devices', '全部']] as const;

interface PickerProps {
  layers: MapLayers;
  overhead: boolean;
  toggleOverhead: () => void;
  expanded: boolean;
  hasNetwork: boolean;
  hasSurvey: boolean;
  toggle: () => void;
  change: (value: MapLayers) => void;
}

/** 多选只改变叠加内容，保持相机、房间和实时订阅独立。 */
export function LayerPicker({ layers, overhead, toggleOverhead, expanded, hasNetwork, hasSurvey, toggle, change }: PickerProps) {
  const options = OPTIONS.filter(([key]) => {
    if (key === 'network') return hasNetwork;
    return key === 'ceiling' || key === 'effects' || hasSurvey;
  });
  const visible = options.filter(([key]) => layers[key] && key !== 'effects');
  return <>
    {expanded && <div className={styles.dismiss} onClick={toggle}/>}
    <div className={styles.layers} data-expanded={expanded}>
      <button className={styles.trigger} aria-label="图层" aria-expanded={expanded} onClick={toggle}>
        <Layers/>图层
        {visible.length > 0 && <span>{visible.map(([key, name, Icon]) =>
          <Icon key={key} data-circuit={key} aria-label={name}/>)}</span>}
      </button>
      {expanded && <section aria-label="选择图层" className={styles.layerPanel}>
        <header><strong>显示图层</strong>
          <button onClick={() => change(DEFAULT_LAYERS)}>恢复默认</button>
          <button aria-label="关闭图层" onClick={toggle}><X/></button>
        </header>
        <div className={styles.furniture} role="group" aria-label="家具">
          <span><Sofa/>家具</span>
          {FURNITURE.map(([key, name, hint]) => <button key={key} title={hint} aria-label={name}
            aria-pressed={layers.furniture === key} onClick={() => change({ ...layers, furniture: key })}>
            {name}
          </button>)}
        </div>
        <div className={styles.layerGrid}>
          {options.map(([key, name, Icon]) => <button key={key} aria-pressed={layers[key]} data-circuit={key}
            onClick={() => change({ ...layers, [key]: !layers[key] })}>
            <Icon/>{name}{layers[key] && <Check size={12}/>}
          </button>)}
        </div>
        <div className={styles.pinChoice}>
          <button type="button" role="switch" aria-checked={layers.hidePins}
            onClick={() => change({ ...layers, hidePins: !layers.hidePins })}>
            隐藏触发点<span className={styles.pinSwitch} aria-hidden="true"/>
          </button>
          {layers.hidePins ? <p className={styles.pinHint}>
            <MousePointerClick aria-hidden="true"/>点模型打开卡片
          </p> : <div role="group" aria-label="触发点范围">
            {PINS.map(([key, name]) => <button key={key} aria-pressed={layers.pins === key}
              onClick={() => change({ ...layers, pins: key })}>{name}</button>)}
          </div>}
        </div>
        <div className={styles.views}>
          <button className={styles.preset} aria-pressed={overhead} onClick={toggleOverhead}>
            <Grid2X2/>俯视图{overhead && <Check size={14}/>}
          </button>
          {hasNetwork && hasSurvey && <button className={styles.preset} onClick={() => {
            change(NETWORK_LAYERS);
            toggle();
          }}><Network/>网络布线</button>}
        </div>
      </section>}
    </div>
  </>;
}
