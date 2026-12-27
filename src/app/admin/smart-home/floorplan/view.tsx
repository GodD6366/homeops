'use client';

import {
  AirVent, Blinds, Droplets, Eye, Fan, Footprints, Pencil, Lightbulb, Refrigerator, Shirt, Speaker, Wind,
  RefreshCw, Search, Snowflake, Sun, X,
} from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';

import { ClientStatus, connections } from '@/app/admin/smart-home/floorplan/clients';
import { Controls } from '@/app/admin/smart-home/floorplan/controls';
import { deviceMotion, rodPose } from '@/app/admin/smart-home/floorplan/device-motion';
import { LayerPicker } from '@/app/admin/smart-home/floorplan/layer-picker';
import { DEFAULT_LAYERS, layerQuery, zoneSurvey } from '@/app/admin/smart-home/floorplan/map-layers';
import { NasInspector } from '@/app/admin/smart-home/floorplan/nas-inspector';
import { Network, usePlanNetwork } from '@/app/admin/smart-home/floorplan/network';
import styles from '@/app/admin/smart-home/floorplan/plan.module.css';
import { PlacementEditor } from '@/app/admin/smart-home/floorplan/placement-editor';
import { Readouts } from '@/app/admin/smart-home/floorplan/readouts';
import { FlatPlan, RoomPicker, useFloorplanStage, ViewTools } from '@/app/admin/smart-home/floorplan/scene-view';
import { ShareButton } from '@/app/admin/smart-home/floorplan/share-button';
import { DrawingKey, DrawingLabels } from '@/app/admin/smart-home/floorplan/survey';
import { useSceneReadings } from '@/app/admin/smart-home/floorplan/use-scene-readings';
import { WalkView } from '@/app/admin/smart-home/floorplan/walk-view';
import { useSmartHome } from '@/app/admin/smart-home/use-smart-home';
import { fmt, value } from '@/app/admin/smart-home/view';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import { useBoardFullscreen } from '@/app/netdash/use-board-fullscreen';
import { CHANNELS, controlId, isAvailable } from '@/app/utils/scene-controls';

import type { ModelEffect } from 'openhome-3d';
import type { MapLayers } from '@/app/admin/smart-home/floorplan/map-layers';
import type { HomePlan, NetworkPoint, Placement } from '@/app/server/smart-home/floorplan';
import type { HomeEntity, SmartHomeSnapshot } from '@/app/types/smart-home.type';

interface ViewProps {
  edit?: boolean;
  plan: HomePlan | null;
  hasNetwork: boolean;
  initialLayers: MapLayers;
  initialZone?: string;
}
type PlanData = Pick<SmartHomeSnapshot, 'entities' | 'directory' | 'warnings'>;

interface PlanProps extends ViewProps {
  plan: HomePlan;
  data?: PlanData;
  guestToken?: string;
  isLive: boolean;
  loading: boolean;
  error?: string;
  refresh: () => Promise<void>;
}

export interface Device {
  item: Placement;
  primary?: HomeEntity;
  values: HomeEntity[];
  status: string;
  tone: string;
}

function primaryStatus(item: Placement, primary: HomeEntity, values?: HomeEntity[]) {
  const state = primary.state;
  if (['monitor', 'computer'].includes(item.model) && ['on', 'off'].includes(state))
    return state === 'on' ? '插座通电' : '插座断电';
  if (item.model === 'airer') return rodPose(item, primary, values)?.label ?? '位置未上报';
  if (primary.domain === 'cover' && typeof primary.details.current_position === 'number' &&
      !['unavailable', 'unknown'].includes(state)) return '开度 ' + primary.details.current_position + '%';
  if (item.model === 'ceiling' && item.channels?.lamp && state === 'off') return '主灯关';
  if (item.model === 'fridge' && primary.unit && Number.isFinite(Number(state))) {
    const mode = values?.find(v => v.id === item.channels?.fridgeMode);
    return isAvailable(mode) ? mode.state + '模式' : '冷藏 ' + value(primary);
  }
  if (primary.domain === 'light' && state === 'on' && typeof primary.details.brightness === 'number') {
    return '亮度 ' + Math.round(primary.details.brightness / 255 * 100) + '%';
  }
  if (primary.domain === 'climate' && ['heat', 'cool'].includes(state) && typeof primary.details.temperature === 'number')
    return value(primary) + ' ' + primary.details.temperature + '°C' +
      (primary.details.hvac_action === 'idle' ? ' · 待机' : '');
  if (item.model === 'tablet' && primary.unit === '%' && Number.isFinite(Number(state))) return '电量 ' + value(primary);
  return value(primary);
}

function devices(plan: HomePlan, data?: PlanData, nodes?: NetworkPoint[], staticView = false): Device[] {
  const clients = new Map(nodes?.flatMap(node => connections(node)
    .map(client => [client.itemId, client] as const)));
  const entities = new Map(data?.entities.map(e => [e.id, e]));
  return plan.items.filter(p => p.name).map(item => {
    // 一个设备可有多个开关。只显示已核对的主实体，绝不拿指示灯代替工作状态。
    const lookup = (id: string) => {
      const entity = entities.get(id);
      return entity?.deviceId === item.deviceId ? entity : undefined;
    };
    const primary = lookup(item.readings[0]);
    const values = item.readings.map(lookup).filter((e): e is HomeEntity => !!e);
    const state = primary?.state;
    const missing = !state || ['unknown', 'unavailable'].includes(state);
    if (item.infraHostId) return { item, values, primary, status: 'NAS 监控', tone: 'read' };
    const client = clients.get(item.id);
    if (!item.deviceId && client) {
      const status = client.online == null ? '连接未知' : client.online ? '已接入' : '离线';
      return { item, values, primary, status, tone: 'read' };
    }
    const status = !item.deviceId ? '未关联' : !data ? staticView ? '仅模型' : '待同步' :
      item.model === 'tablet' && missing ? '等待上报' : !primary ? '未找到实体' : primaryStatus(item, primary, values);
    const tone = !item.deviceId || !data ? 'none' : missing ? 'missing' :
      ['off', 'closed', 'idle', 'Idle', '关机', '关机中', '待机', '待机中'].includes(state) ? 'idle' : 'read';
    return { item, values, primary, status, tone };
  });
}

const ICONS: Record<string, typeof Lightbulb> = {
  vent: AirVent, curtain: Blinds, sheer: Blinds, humidifier: Droplets, purifier: Wind,
  airer: Shirt, bathFan: Fan, fridge: Refrigerator, speaker: Speaker, hood: Fan,
};
function iconFor(item: Placement) {
  if (!CHANNELS.some(channel => controlId(item, channel))) return;
  return ICONS[item.model] ?? Lightbulb;
}

interface InspectorProps {
  nodes?: NetworkPoint[];
  device: Device;
  data?: PlanData;
  readOnly: boolean;
  isStale: boolean;
  refresh: () => Promise<void>;
  close: () => void;
}

function Inspector({ device, nodes, data, isStale, readOnly, refresh, close }: InspectorProps) {
  const { item, values, primary, status, tone } = device;
  const controllable = !readOnly && !isStale && CHANNELS.some(channel =>
    isAvailable(values.find(v => v.id === controlId(item, channel))));
  const tablet = item.model === 'tablet';
  const version = tablet && data?.directory.find(device => device.id === item.deviceId)?.softwareVersion;
  // 部分传感器可能还没有上报。按绑定的实体 ID 取值，避免把存储量误显示成充电状态。
  const tabletReading = (index: number) => values.find(e =>
    e.id === item.readings[index] && !['unknown', 'unavailable'].includes(e.state));
  const charging = tablet && tabletReading(1);
  const storage = tablet && tabletReading(2);
  return (
    <section className={styles.inspector} role="dialog" aria-label={item.name}>
      <header>
        <div><small>{item.zone} · {primary && tone !== 'missing' ? fmt(primary.updated) + ' 更新' : item.deviceId ? '智能家居' : tone === 'read' ? '网络设备' : '仅模型'}</small>
          <h2>{item.name} <strong data-tone={tone}>{isStale && primary && '上次 '}{status}</strong></h2>
        </div>
        <button aria-label="关闭设备详情" onClick={close}><X size={18}/></button>
      </header>
      {!readOnly && item.infraHostId && <p>网络监控未启用，暂时无法读取 NAS 数据。</p>}
      {nodes && <ClientStatus itemId={item.id} nodes={nodes}/>}
      <Readouts item={item} values={values} readOnly={readOnly}/>
      {controllable && <Controls item={item} values={values} refresh={refresh}/>}
      {(version || charging || storage) && <p>{[version && '系统版本 ' + version,
        charging && value(charging), storage && '可用存储 ' + value(storage)].filter(Boolean).join(' · ')}</p>}
      {item.model === 'washer' && <p>{item.readings.slice(0, 2).map((id, i) => {
        const drum = values.find(v => v.id === id);
        return (i ? '上桶 ' : '下桶 ') + (drum ? value(drum) : '未上报');
      }).join(' · ')}</p>}
      {item.model === 'airer' && !controllable && <p>{[
        ...(item.variant === 'dual' ? item.readings.slice(0, 2).map((id, i) => {
          const rod = values.find(v => v.id === id);
          return '晾杆 ' + (i + 1) + ' ' + (rod ? primaryStatus(item, rod) : '未上报');
        }) : ['单根隐形杆']),
        ...values.filter(v => v.domain === 'light').map(v => '照明 ' + value(v)),
      ].join(' · ')}</p>}
      {item.model === 'heaterCabinet' && <p>{values.slice(1).map(entity => {
        if (entity.name.endsWith('进水温度')) return '进水 ' + value(entity);
        if (entity.name.includes('水流量')) return '水流量 ' + value(entity) +
          (!entity.unit && Number.isFinite(Number(entity.state)) ? ' L/min' : '');
        return null;
      }).filter(Boolean).join(' · ')}</p>}
      {item.note && <p>{item.note}</p>}
      {!item.deviceId && tone !== 'read' && <p>尚未关联智能家居设备。</p>}
    </section>
  );
}

function OwnerPlan(props: ViewProps & { plan: HomePlan }) {
  const { data: snapshot, loading, refresh, error } = useSmartHome(30000);
  const { data, isLive } = useSceneReadings(snapshot);
  return <Plan {...props} data={data} loading={loading} refresh={refresh} error={error} isLive={isLive}/>;
}

/** 两种入口共用查看交互。仅所有者挂载管理订阅、分享入口和实控组件。 */
export function Plan({ plan, hasNetwork, initialLayers, initialZone, guestToken, data, isLive, loading, error, refresh }: PlanProps) {
  const { panel, full, toggleFull, screenError, exit: exitFull } = useBoardFullscreen();
  const readOnly = guestToken !== undefined;
  const staticView = readOnly && !isLive;
  const isStale = !!error;
  const [selected, select] = useState('');
  const [node, setNode] = useState('');
  const [route, setRoute] = useState('');
  const [zone, setZone] = useState(() => plan.zones.findIndex(z => z.name === initialZone));
  const [top, setTop] = useState(false);
  const [normalDay, setNormalDay] = useState(staticView);
  const [walkDay, setWalkDay] = useState(true);
  const walking = useSearchParams().get('walk') === '1';
  const day = walking ? walkDay : normalDay;
  const [savedLayers, setLayers] = useState(initialLayers);
  const layers = useMemo(() => walking ? { ...DEFAULT_LAYERS, hidePins: true, ceiling: true,
    effects: savedLayers.effects } : savedLayers, [walking, savedLayers]);
  // 单点查看摄像头等仅有网络关联的设备时，也可读到连接状态，无需打开全屋节点标记。
  const lookupNetwork = hasNetwork && (layers.network || plan.items.some(i => i.id === selected && !i.deviceId && !i.infraHostId));
  const network = usePlanNetwork(lookupNetwork, guestToken);
  const overhead = layers.dimensions || top;
  // AP 可跨房间覆盖。查看接入设备时临时展示全屋，关闭后回到原区域。
  const activeZone = walking || layers.dimensions || node ? -1 : zone;
  const zoneView = plan.zones[activeZone];
  const scopedPlan = useMemo(() => ({
    ...plan, survey: zoneSurvey(plan.survey, zoneView),
  }), [plan, zoneView]);
  const [menu, setMenu] = useState<'finder' | 'rooms' | 'layers' | ''>('');
  const [query, setQuery] = useState('');

  const nodes = lookupNetwork ? network.nodes : undefined;
  const all = useMemo(() => devices(plan, data, nodes, staticView), [plan, data, nodes, staticView]);
  const readings = useMemo(() => {
    const map = new Map<string, HomeEntity>();
    const effects = new Map<string, ModelEffect>();
    const drops = new Map<string, (number | undefined)[]>();
    if (!isStale) for (const { item, primary, values } of all) {
      const motion = deviceMotion(item, values);
      if (motion) effects.set(item.id, motion);
      // 浴霸和晾衣架只读取独立照明通道，不把制热或升降状态当作灯光。
      const reading = ['bathFan', 'airer'].includes(item.model) ? values.find(v => v.domain === 'light') : primary;
      if (reading) map.set(item.id, reading);
      if (item.model === 'airer') {
        // 按绑定次序保留槽位，第二根的读数不能代替离线的第一根。
        const rods = item.readings.slice(0, item.variant === 'dual' ? 2 : 1);
        drops.set(item.id, rods.map(id => rodPose(item, values.find(v => v.id === id), values)?.drop));
      }
    }
    return { states: map, drops, effects };
  }, [all, isStale]);
  const current = all.find(({item}) => item.id === selected);
  // 从全屋搜索也可按路由器别名反查模型，例如笔记本的 Wi-Fi 名称。
  const search = query.trim().toLowerCase();
  const matchingIds = new Set(menu === 'finder' && search ?
    nodes?.flatMap(n => connections(n)
      .filter(client => [client.label, client.name].some(name => name?.toLowerCase().includes(search)))
      .map(client => client.itemId)) : []);
  // 线路和家电可以同名，选中线路不能误开同名设备的操作面板。
  const choose = useCallback((id: string, isRoute = false) => {
    select(isRoute ? '' : id);
    setRoute(previous => isRoute && previous !== id ? id : '');
    setNode('');
    setMenu('');
  }, []);
  const matches = menu === 'finder' ? all.filter(({ item }) => matchingIds.has(item.id) ||
    (item.zone + item.name).toLowerCase().includes(search)) : [];
  const { canvas, markers, stage, failed } = useFloorplanStage(plan, choose);
  const changeWalk = useCallback((enabled: boolean) => {
    choose('');
    const url = new URL(window.location.href);
    if (enabled) url.searchParams.set('walk', '1');
    else url.searchParams.delete('walk');
    window.history.replaceState(null, '', url);
  }, [choose]);
  useLayoutEffect(() => { stage?.setWalking(walking); }, [stage, walking]);
  useLayoutEffect(() => { stage?.walk?.fullscreen(full, exitFull); }, [stage, walking, full, exitFull]);
  const project = useCallback((reveal = false) => stage?.projectNetwork(reveal), [stage]);
  useEffect(() => {
    stage?.update(selected, route, readings, day, layers, scopedPlan.survey);
  }, [selected, route, stage, readings, day, layers, scopedPlan, walking]);
  useEffect(() => {
    stage?.focus(activeZone, overhead, layers.dimensions);
  }, [stage, activeZone, overhead, layers.dimensions, walking]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat) return;
      if (walking && full) return exitFull();
      if (stage?.walk?.previewScene) stage.walk.viewModel(false);
      else choose('');
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [choose, walking, stage, full, exitFull]);

  function changeLayers(next: MapLayers) {
    setLayers(next);
    if (!next.network) setNode('');
    if (!scopedPlan.survey?.routes.some(r => route === r.id && next[r.kind])) setRoute('');
    const url = new URL(window.location.href);
    const query = layerQuery(next);
    if (query) url.searchParams.set('layers', query);
    else url.searchParams.delete('layers');
    window.history.replaceState(null, '', url);
  }
  function jump(next: number, focus = '') {
    choose(focus);
    if (layers.dimensions) changeLayers({ ...layers, dimensions: false });
    const url = new URL(window.location.href);
    if (plan.zones[next]) url.searchParams.set('zone', plan.zones[next].name);
    else url.searchParams.delete('zone');
    window.history.replaceState(null, '', url);
    setZone(next);
    setTop(false);
    if (zone === next && !overhead) stage?.focus(next, false);
  }
  function open(next: 'rooms' | 'finder' | 'layers') {
    choose('');
    setQuery('');
    setMenu(menu === next ? '' : next);
  }

  return (
    <section ref={panel} data-floorplan="" aria-label={readOnly ? '只读 3D 户型图' : '3D 户型图'} data-guest={readOnly || undefined}
      className={styles.stage} data-day={day} data-dev={process.env.NODE_ENV === 'development'}
      data-walking={walking && !failed} data-wires={layers.power || layers.ethernet} data-open={!!current}>
      {failed ? (
        <div className={styles.fallback}>
          <FlatPlan plan={plan}/>
          {all.map(({ item, status, tone }) => <button key={item.id} className={styles.marker}
            style={{ left: item.x / plan.widthMm * 100 + '%', top: item.z / plan.heightMm * 100 + '%' }}
            data-tone={tone} aria-label={item.name + ' · ' + status} onClick={() => choose(item.id)}/>)}
          <p>当前浏览器无法渲染 3D，可点平面图或搜索设备。</p>
        </div>
      ) : <>
        <canvas ref={canvas} aria-label={walking ? '游戏模式，WASD 或摇杆行走，拖动环顾，全屏后鼠标环顾，Esc 退出全屏，左键操作，右键查看详情' :
          '三维户型，拖动旋转，双指缩放，直接点击设备打开卡片，点击网络节点或线路查看详情'}/>
        {!stage && <span className={styles.loading}>正在绘制户型…</span>}
        <div ref={markers} className={styles.markers} data-layer={node || layers.hidePins ? 'none' : layers.pins} hidden={!stage || walking}>
          <DrawingLabels drawing={layers} plan={scopedPlan}/>
          {all.map(({item, status, tone, primary, values}) => {
            const motion = readings.effects.get(item.id)?.kind;
            const mode = item.model === 'vent' ? motion : undefined;
            const Icon = mode === 'heat' ? Sun : mode === 'cool' ? Snowflake : mode === 'dry' ? Droplets :
              mode === 'fan' ? Wind : iconFor(item);
            const target = primary?.details.temperature;
            const badge = (mode === 'heat' || mode === 'cool') && typeof target === 'number' && Number.isFinite(target)
              ? Number(target.toFixed(1)) + '°' : undefined;
            return <button type="button" key={item.id} className={styles.marker} data-marker={item.id}
              data-control={!!Icon} data-lit={!isStale && values.some(e => e.domain === 'light' && e.state === 'on' &&
                (primary?.domain !== 'light' || primary.id === e.id))}
              data-effect={motion} data-badge={!!badge}
              data-running={!!motion || (!isStale && primary?.state === 'on')}
              aria-label={item.name + ' · ' + status} aria-pressed={item.id === selected}
              data-tone={isStale ? 'none' : tone} onClick={() => choose(item.id === selected ? '' : item.id)}>
              {badge && Icon ? <b><Icon size={14}/>{badge}</b> : Icon && <Icon size={15}/>}
              <span>{item.name} · {isStale ? '上次 ' : ''}{status}</span>
            </button>;
          })}
          {layers.network && <Network {...network} zone={zoneView} selected={node} select={name => {
            choose('');
            setNode(name);
          }} project={project}/>}
        </div>
        {walking ? stage && <WalkView stage={stage} plan={plan} exit={() => changeWalk(false)}
          devices={all} isStale={isStale} refresh={refresh} inspect={choose}
          paused={!!selected} readOnly={readOnly} day={day} toggleDay={() => setWalkDay(!day)} full={full} toggleFull={toggleFull}/> : <>
          <RoomPicker plan={plan} activeZone={activeZone} expanded={menu === 'rooms'} toggle={() => open('rooms')} jump={jump}/>
          <LayerPicker layers={layers} expanded={menu === 'layers'} toggle={() => open('layers')}
            overhead={overhead} toggleOverhead={() => {
              if (layers.dimensions) changeLayers({ ...layers, dimensions: false });
              setTop(!overhead);
              setMenu('');
            }}
            hasNetwork={hasNetwork} hasSurvey={!!plan.survey} change={changeLayers}/>
          <DrawingKey token={guestToken} plan={scopedPlan} drawing={layers} id={route} select={id => choose(id, true)}/>
          <ViewTools day={day} setDay={setNormalDay} full={full} toggleFull={toggleFull}
            reset={() => stage?.focus(activeZone, overhead, layers.dimensions)} zoom={factor => stage?.zoom(factor)}/>
        </>}
      </>}
      <div className={styles.utility} hidden={walking && !failed}>
        <button aria-label="查找设备" title="查找设备" aria-expanded={menu === 'finder'} onClick={() => open('finder')}>
          {menu === 'finder' ? <X/> : <Search/>}
        </button>
        {readOnly ? <span className={styles.readOnly}><Eye size={16}/>只读</span> :
          <ShareButton onOpen={() => choose('')}/>}
        <button aria-label="刷新设备状态" title={isLive ? '实时同步中，点击刷新' : '刷新设备快照'}
          disabled={loading} data-live={isLive && !error && !!data} onClick={() => void refresh()}>
          <RefreshCw className={loading ? 'animate-spin' : ''}/>
        </button>
        {stage && !failed && !walking && !menu && !current && !node && !route &&
          <div className={styles.modes} role="group" aria-label="切换模式">
            {!readOnly && <a href="?edit=1" title="编辑模式" aria-label="编辑模式"><Pencil/></a>}
            <button title="游戏模式" aria-label="游戏模式 · 第一人称" onClick={() => changeWalk(true)}>
              <Footprints/>
            </button>
          </div>}
      </div>
      {menu === 'finder' && <section className={styles.finder} aria-label="查找设备">
        <input type="search" data-inset-input="" aria-label="设备名称或房间" placeholder="设备名称或房间" value={query}
          onChange={event => setQuery(event.target.value)}/>
        {!readOnly && <p className={styles.analysis}>
          设备分析 · {matches.length} 项
          {data && <> · {isStale && '上次'}状态缺失 {matches.filter(d => d.tone === 'missing').length}
            {' · '}离线 {matches.filter(d => d.status === '离线').length}</>}
        </p>}
        {matches.map(({item, status}) => (
          <button key={item.id} onClick={() => jump(plan.zones.findIndex(p => p.name === item.zone), item.id)}>
            <small>{item.zone}</small>{item.name}<span>{status}</span>
          </button>
        ))}
        {data?.warnings.map(w => <p key={w}>{w}</p>)}
      </section>}
      {current && !readOnly && current.item.infraHostId && hasNetwork ?
        <NasInspector key={selected} name={current.item.name} zone={current.item.zone} hostId={current.item.infraHostId}
          close={() => choose('')}/> : current && <Inspector readOnly={readOnly} key={selected} device={current} data={data} nodes={nodes} isStale={isStale}
        refresh={refresh} close={() => choose('')}/>}
      {(screenError || isStale) && <span className={styles.notice} role="alert">
        {screenError || (data ? '同步中断，显示上次读数' : error)}
      </span>}
    </section>
  );
}

export default function FloorplanView({ plan, edit, ...props }: ViewProps) {
  return (
    <AdminConsoleShell eyebrow="家庭生活" title="3D 户型图" bare>
      {plan && edit ? <PlacementEditor plan={plan}/> : plan ? <OwnerPlan plan={plan} {...props}/> :
        <p className="u5-alert u5-alert-warn">本机未导入有效的户型配置，请检查户型与家具文件。</p>}
    </AdminConsoleShell>
  );
}
