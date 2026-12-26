'use client';

import {
  ArrowRight,
  BatteryLow,
  ChevronDown,
  CircleAlert,
  ClipboardList,
  Cpu,
  House,
  RefreshCw,
  Thermometer,
  Wind,
  Zap,
} from 'lucide-react';
import { useState } from 'react';

import { useSmartHome } from '@/app/admin/smart-home/use-smart-home';
import AdminConsoleShell from '@/app/components/AdminConsoleShell';
import styles from '@/app/admin/smart-home/home.module.css';

import type { HomeEntity, HomeReading, HomeTask, SmartHomeSnapshot } from '@/app/types/smart-home.type';

const TABS = ['家庭概览', '能源中心', '环境监测', '设备维护', '全部设备'] as const;
type Tab = (typeof TABS)[number];
const LABELS: Record<string, string> = {
  on: '开启',
  off: '关闭',
  open: '已打开',
  closed: '已关闭',
  heat: '制热',
  cool: '制冷',
  dry: '除湿',
  fan_only: '送风',
  opening: '开启中',
  closing: '关闭中',
  auto: '自动',
  docked: '已回充',
  cleaning: '清扫中',
  idle: '待机',
  Idle: '待机',
  Open: '已打开',
  Closed: '已关闭',
  Normal: '正常',
  Low: '偏低',
  Linked: '已连接',
  Charging: '充电中',
  'Not Charging': '未充电',
  Full: '已充满',
  Unplugged: '未接电源',
  paused: '暂停',
  playing: '播放中',
  unknown: '未知',
  unavailable: '不可用',
  home: '在家',
  not_home: '离家',
  locked: '已锁',
  unlocked: '未锁',
  temperature: '目标温度',
  current_temperature: '当前温度',
  current_humidity: '当前湿度',
  hvac_action: '空调动作',
  brightness: '亮度',
  current_position: '开度',
  battery_level: '电量',
  percentage: '百分比',
  installed_version: '当前版本',
  latest_version: '最新版本',
  device_class: '设备类别',
  last_triggered: '上次触发',
  color_temp_kelvin: '色温',
  preset_mode: '预设',
  volume_level: '音量',
  fan_mode: '风速',
  mode: '模式',
  humidity: '湿度',
  light: '灯光',
  climate: '空调与浴霸',
  cover: '窗帘与晾衣架',
  sensor: '传感器',
  binary_sensor: '二值传感器',
  switch: '开关',
  fan: '风机',
  humidifier: '加湿器',
  water_heater: '热水器',
  vacuum: '扫拖机器人',
  media_player: '影音',
  select: '选项',
  number: '参数',
  event: '事件',
  button: '按钮',
  notify: '通知',
  update: '更新',
  scene: '场景',
  automation: '自动化',
  device_tracker: '位置',
  person: '人员',
  remote: '遥控器',
  text: '文本',
};
const label = (key: string) => (Object.hasOwn(LABELS, key) ? LABELS[key] : key);
export const fmt = (time: number) =>
  new Date(time).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
const isMissing = (e: HomeEntity) => ['unknown', 'unavailable'].includes(e.state);
export function value(e?: HomeEntity) {
  if (!e) return '—';
  if (isMissing(e)) return label(e.state);
  if (e.domain === 'update') return e.state === 'on' ? '可更新' : '已是最新';
  if (e.unit === '% available') return e.state + '%';
  if (e.unit === 'CNY') return '¥' + e.state;
  if (/^\d{4}-\d\d-\d\dT/.test(e.state) && Number.isFinite(Date.parse(e.state)))
    return fmt(Date.parse(e.state));
  return label(e.state) + (e.unit === 'kWh' ? ' 度' : e.unit);
}
function title(e: HomeEntity) {
  return (
    e.name
      .replace(e.device, '')
      .trim()
      .replace(/^(环境参数|温湿度传感器|功耗参数|TDS检测) /, '')
      .trim() || e.name
  );
}

interface DataProps {
  data: SmartHomeSnapshot;
}
interface TrendProps {
  entity: HomeEntity;
  readings: HomeReading[];
}
function Trend({ entity, readings }: TrendProps) {
  const [days, setDays] = useState(7);
  const [focus, setFocus] = useState<number>();
  const end = readings.at(-1)?.time ?? 0;
  const start = end - days * 86400000;
  const samples = readings.filter((p) => p.time > start);
  const isMeter = /电表/.test(entity.name);
  // 电表保留上报变化，避免重复采样被误认为新增用电。
  const changes = samples.filter((p, i) => !isMeter || !i || p.value !== samples[i - 1].value);
  const slots = days === 30 ? 30 : days * 24;
  const buckets = new Map<number, HomeReading>();
  for (const point of changes) {
    const index = Math.max(0, slots - 1 - Math.floor((((end - point.time) / 86400000) * slots) / days));
    buckets.set(index, point);
  }
  const points = isMeter ? changes.slice(-30) : [...buckets.values()];
  const high = Math.max(...points.map((p) => p.value), 0);
  const low = Math.min(...points.map((p) => p.value), 0);
  const active = points.find((p) => p.time === focus) ?? points.at(-1);
  if (!active || readings.length < 2)
    return <p className={styles.note}>历史采样不足，累积更多读数后显示趋势。</p>;
  return (
    <div className={styles.trend}>
      <div className={styles.head}>
        <span>
          {fmt(active.time)}　
          <b className="u5-mono">
            {active.value} {entity.unit}
          </b>
        </span>
        <select
          className={styles.select}
          aria-label="趋势范围"
          value={days}
          onChange={(event) => {
            setDays(Number(event.target.value));
            setFocus(undefined);
          }}
        >
          <option value={1}>24 小时</option>
          <option value={7}>7 天</option>
          <option value={30}>30 天</option>
        </select>
      </div>
      {points.length < 2 ? (
        <p className={styles.note}>该时段仅一个读数，暂无变化趋势。</p>
      ) : (
        <>
          <div className={styles.bars} aria-label={entity.name + ' 趋势'}>
            {(isMeter ? points : Array.from({ length: slots }, (_, i) => buckets.get(i))).map(
              (point, index) =>
                point ? (
                  <button
                    type="button"
                    key={point.time}
                    title={fmt(point.time) + ' · ' + point.value + entity.unit}
                    aria-label={fmt(point.time) + ' ' + point.value + entity.unit}
                    aria-pressed={active.time === point.time}
                    onMouseEnter={() => setFocus(point.time)}
                    onFocus={() => setFocus(point.time)}
                    onClick={() => setFocus(point.time)}
                  >
                    <span
                      style={{
                        height: Math.max(2, (Math.abs(point.value) / (high - low || 1)) * 100) + '%',
                        bottom: ((Math.min(0, point.value) - low) / (high - low || 1)) * 100 + '%',
                      }}
                    />
                  </button>
                ) : (
                  <i key={'empty' + index} />
                ),
            )}
          </div>
          <div className={styles.axis}>
            <span>{fmt(isMeter ? points[0].time : start)}</span>
            <span>{fmt(isMeter ? points.at(-1)!.time : end)}</span>
          </div>
        </>
      )}
      <small>
        {isMeter
          ? '按读数变化顺序展示，最多 30 次 · 时间为上报时间'
          : (days === 30 ? '按天' : '按小时') + '取末次采样 · 空缺表示无数据'}
      </small>
    </div>
  );
}

function Queue({ data, limit }: DataProps & { limit?: number }) {
  const byId = new Map(data.entities.map((e) => [e.id, e]));
  return (
    <div>
      {!data.tasks.length && <p className={styles.note}>当前没有匹配维护规则的待办。</p>}
      {data.tasks.slice(0, limit).map((t) => {
        const e = byId.get(t.id)!;
        return (
          <article key={t.id} className={styles.task}>
            <span className={styles.tag} data-level={t.priority}>
              {t.priority}
            </span>
            <div>
              <b>
                {e.area} · {e.name}
              </b>
              <p>
                {t.reason}，{t.action}
              </p>
            </div>
            <strong className="u5-mono">{value(e)}</strong>
          </article>
        );
      })}
    </div>
  );
}

interface RowsProps extends DataProps {
  items: HomeEntity[];
}
export function Rows({ items, data }: RowsProps) {
  const tasks = new Map<string, HomeTask>(data.tasks.map((t) => [t.id, t]));
  return (
    <div className={styles.rows}>
      {items.map((e) => {
        const task = tasks.get(e.id);
        return (
          <details key={e.id}>
            <summary>
              <div>
                <small>
                  {e.area} · {e.device || label(e.domain)}
                </small>
                <b>{title(e)}</b>
              </div>
              {task && (
                <span className={styles.tag} data-level={task.priority}>
                  {task.priority}
                </span>
              )}
              <strong className="u5-mono" data-muted={isMissing(e)}>
                {value(e)}
              </strong>
              <ChevronDown size={14} />
            </summary>
            <div className={styles.detail}>
              <div>
                {e.name} · {label(e.domain)} · 更新于 {fmt(e.updated)}
              </div>
              <code>{e.id}</code>
              {task && (
                <p>
                  {task.reason} · {task.action}
                </p>
              )}
              <div className={styles.attributes}>
                {Object.entries(e.details).map(([k, v]) => (
                  <span key={k}>
                    {label(k)}　{String(v)}
                  </span>
                ))}
              </div>
              {data.history[e.id] && <Trend entity={e} readings={data.history[e.id]} />}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function Meters({ data }: DataProps) {
  const meters = data.entities
    .filter((e) => e.category === '能源' && /上一日用电量/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  if (!meters.length) return null;
  return (
    <div className={styles.pair}>
      {meters.map((e) => {
        const name = e.name.replace(/\s*上一日用电量.*$/, '');
        const find = (key: string) => data.entities.find((item) => item.name === name + ' ' + key);
        return (
          <section key={e.id} className={'u5-panel ' + styles.panel}>
            <header className={styles.head}>
              <h2 className="u5-sec-title">
                <Zap />
                {name}
              </h2>
              <small>昨日用电</small>
            </header>
            <div className={styles.big}>{value(e)}</div>
            <div className={styles.facts}>
              {['本月用电量', '上一结算月电费', '本年累计电费'].map((key) => (
                <div key={key}>
                  <small>{key}</small>
                  <b className="u5-mono">{value(find(key))}</b>
                </div>
              ))}
            </div>
            <Trend entity={e} readings={data.history[e.id] ?? []} />
          </section>
        );
      })}
    </div>
  );
}

function Overview({ data, visit }: DataProps & { visit: (tab: Tab, area?: string) => void }) {
  const all = data.entities;
  const meters = all.filter((e) => /电表 本月用电量/.test(e.name));
  const metrics = [
    {
      Icon: ClipboardList,
      name: '维护待办',
      val: data.tasks.length + ' 项',
      tab: TABS[3],
      sub: data.tasks.filter((t) => t.priority === '处理').length + ' 项优先处理',
    },
    {
      Icon: Zap,
      name: '本月用电',
      val:
        meters.length &&
        meters.every((e) => !isMissing(e) && e.unit === 'kWh' && Number.isFinite(Number(e.state)))
          ? meters.reduce((n, e) => n + Number(e.state), 0).toFixed(2) + ' 度'
          : '—',
      tab: TABS[1],
      sub: meters.length + ' 块电表合计',
    },
    {
      Icon: Wind,
      name: '室内 PM2.5',
      val: value(all.find((e) => e.name.endsWith('PM2.5'))),
      tab: TABS[2],
      sub: '查看环境监测',
    },
    {
      Icon: Cpu,
      name: '登记设备',
      val: data.devices ? data.devices + ' 台' : '—',
      tab: TABS[4],
      sub: all.length + ' 个实体',
    },
  ];
  const air = all.filter(
    (e) =>
      e.category === '环境' &&
      /环境参数|温湿度传感器/.test(e.name) &&
      /PM2.5$| 温度$|湿度$|甲醛(浓度)?$/.test(e.name),
  );
  const rooms = [...new Set(air.map((e) => e.area))];
  return (
    <>
      <div className={styles.metrics}>
        {metrics.map(({ Icon, name, val, tab, sub }) => (
          <button key={name} className={'u5-panel ' + styles.metric} onClick={() => visit(tab)}>
            <span>
              <Icon size={16} />
              {name}
            </span>
            <strong className="u5-mono">{val}</strong>
            <small>
              {sub}
              <ArrowRight size={14} />
            </small>
          </button>
        ))}
      </div>
      <section className={'u5-panel ' + styles.panel}>
        <header className={styles.head}>
          <h2 className="u5-sec-title">
            <CircleAlert />
            待办事项 · {data.tasks.length}
          </h2>
          <button onClick={() => visit('设备维护')}>
            全部维护 <ArrowRight size={14} />
          </button>
        </header>
        <Queue data={data} limit={6} />
        {data.tasks.length > 6 && (
          <button className="u5-btn u5-btn-secondary" onClick={() => visit('设备维护')}>
            查看其余 {data.tasks.length - 6} 项待办
          </button>
        )}
      </section>
      <section className={'u5-panel ' + styles.panel}>
        <header className={styles.head}>
          <h2 className="u5-sec-title">
            <Thermometer />
            房间环境
          </h2>
          <button onClick={() => visit('环境监测')}>
            全部监测 <ArrowRight size={14} />
          </button>
        </header>
        <div className={styles.rooms}>
          {rooms.map((room) => (
            <button key={room} className="u5-tile-soft" onClick={() => visit('环境监测', room)}>
              <b>
                {room}
                <ArrowRight size={14} />
              </b>
              {air
                .filter((e) => e.area === room)
                .map((e) => (
                  <span key={e.id}>
                    {title(e)}
                    <strong className="u5-mono">{value(e)}</strong>
                  </span>
                ))}
            </button>
          ))}
        </div>
      </section>
      <Meters data={data} />
      <section className={'u5-panel ' + styles.panel}>
        <header className={styles.head}>
          <h2 className="u5-sec-title">
            <House />
            空调与家电
          </h2>
          <button onClick={() => visit('全部设备')}>
            设备清单 <ArrowRight size={14} />
          </button>
        </header>
        <Rows
          data={data}
          items={all.filter(
            (e) =>
              /门锁.*门状态/.test(e.name) ||
              ['climate', 'vacuum', 'water_heater', 'humidifier', 'fan'].includes(e.domain),
          )}
        />
      </section>
    </>
  );
}

interface ExplorerProps extends DataProps {
  tab: Tab;
  initialArea: string;
}
function Explorer({ data, tab, initialArea }: ExplorerProps) {
  const [area, setArea] = useState(initialArea);
  const [domain, setDomain] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [limit, setLimit] = useState(40);
  const category = (
    { 全部设备: '', 设备维护: '维护', 环境监测: '环境', 能源中心: '能源', 家庭概览: '' } as const
  )[tab];
  const all = data.entities.filter(
    (e) =>
      !category || e.category === category || (category === '维护' && data.tasks.some((t) => t.id === e.id)),
  );
  const ids = new Set(data.tasks.map((t) => t.id));
  const items = all.filter(
    (e) =>
      (!area || area === e.area) &&
      (!domain || domain === e.domain) &&
      (!status || (status === '待办' ? ids.has(e.id) : status === e.state)) &&
      [e.area, e.device, e.name, e.id, e.state, label(e.domain)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const areas = [...new Set(all.map((e) => e.area))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const domains = [...new Set(all.map((e) => e.domain))].sort();
  return (
    <>
      {tab === '能源中心' && <Meters data={data} />}
      {tab === '设备维护' && (
        <section className={'u5-panel ' + styles.panel}>
          <h2 className="u5-sec-title">
            <BatteryLow />
            待办事项 · {data.tasks.length}
          </h2>
          <Queue data={data} />
          <p className={styles.note}>
            电池和耗材余量 ≤ 20% 时提醒，≤ 10%
            时优先处理。零寿命、异常代码和状态缺失需核实。读数恢复后自动移除。
          </p>
        </section>
      )}
      <section className={'u5-panel ' + styles.panel}>
        <header className={styles.head}>
          <h2 className="u5-sec-title">
            {category ? category + '指标' : '全部实体'} · {items.length} / {all.length}
          </h2>
          <button
            onClick={() => {
              setArea('');
              setDomain('');
              setStatus('');
              setQuery('');
              setLimit(40);
            }}
          >
            重置筛选
          </button>
        </header>
        <div className={styles.filters} onChange={() => setLimit(40)}>
          <input
            className="u5-input"
            placeholder="搜索设备、指标或实体 ID"
            aria-label="搜索设备"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className={styles.select}
            aria-label="房间"
            value={area}
            onChange={(e) => setArea(e.target.value)}
          >
            <option value="">全部区域</option>
            {areas.map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
          <select
            className={styles.select}
            aria-label="类型"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
          >
            <option value="">全部类型</option>
            {domains.map((d) => (
              <option key={d} value={d}>
                {label(d)}
              </option>
            ))}
          </select>
          <select
            className={styles.select}
            aria-label="状态"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">全部状态</option>
            {['待办', 'on', 'off', 'unknown', 'unavailable'].map((s) => (
              <option key={s} value={s}>
                {label(s)} ({all.filter((e) => (s === '待办' ? ids.has(e.id) : e.state === s)).length})
              </option>
            ))}
          </select>
        </div>
        <p className={styles.note}>展开查看属性和已采集的历史。未知或不可用不代表设备故障。</p>
        <Rows data={data} items={items.slice(0, limit)} />
        {!items.length && <p className={styles.note}>没有符合条件的记录。</p>}
        {items.length > limit && (
          <button className="u5-btn u5-btn-secondary" onClick={() => setLimit((n) => n + 40)}>
            显示更多 · 还剩 {items.length - limit} 项
          </button>
        )}
      </section>
    </>
  );
}

export default function SmartHome() {
  const [tab, setTab] = useState<Tab>('家庭概览');
  const [area, setArea] = useState('');
  const { data, error, loading, refresh } = useSmartHome();
  function visit(next: Tab, room = '') {
    setArea(room);
    setTab(next);
    window.scrollTo(0, 0);
  }
  return (
    <AdminConsoleShell
      title="家庭概览"
      eyebrow="家庭生活"
      tabs={[
        ...TABS.map((name) => ({ label: name, active: name === tab, onClick: () => visit(name) })),
      ]}
    >
      <div className={styles.page}>
        <header className={styles.head}>
          <h1 className="u5-sec-title">
            <House />
            家庭概览
          </h1>
          <div className={styles.modes}>
            <small>
              {data
                ? (error ? '上次成功 ' : '同步于 ') + fmt(data.time)
                : loading
                  ? '正在同步设备和历史…'
                  : '同步中断'}
            </small>
            <button
              aria-label="刷新家庭概览"
              className="u5-btn u5-btn-secondary"
              disabled={loading}
              onClick={() => void refresh()}
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </header>
        {error && (
          <div role="alert" className="u5-alert u5-alert-bad">
            {error} {data && '下方为上次成功读取的快照。'}
          </div>
        )}
        {data?.warnings.map((w) => (
          <div key={w} className="u5-alert u5-alert-warn">
            {w}
          </div>
        ))}
        {data &&
          (tab === '家庭概览' ? (
            <Overview data={data} visit={visit} />
          ) : tab === '全部设备' ? (
            <Directory data={data} />
          ) : (
            <Explorer key={tab + area} data={data} tab={tab} initialArea={area} />
          ))}
      </div>
    </AdminConsoleShell>
  );
}

function Directory({ data }: DataProps) {
  const [mode, setMode] = useState(data.directory?.length ? 'devices' : 'entities');
  const [area, setArea] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const ids = new Set(data.tasks.map((t) => t.id));
  const grouped = new Map<string, HomeEntity[]>();
  const attention = new Set<string>();
  for (const e of data.entities) {
    if (!e.deviceId) continue;
    const items = grouped.get(e.deviceId) ?? [];
    items.push(e);
    grouped.set(e.deviceId, items);
    if (ids.has(e.id)) attention.add(e.deviceId);
  }
  const rank = (id: string) => (attention.has(id) ? 0 : grouped.has(id) ? 1 : 2);
  const directory = (data.directory ?? [])
    .filter(
      (d) =>
        (!area || d.area === area) &&
        [d.name, d.model, d.area, d.softwareVersion].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => rank(a.id) - rank(b.id) || a.area.localeCompare(b.area, 'zh-CN'));
  const areas = [...new Set(data.directory?.map((d) => d.area))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return (
    <>
      <div className={styles.modes}>
        <button
          className="u5-btn u5-btn-secondary"
          aria-pressed={mode === 'devices'}
          onClick={() => {
            setSelected('');
            setMode('devices');
          }}
        >
          设备 {data.devices}
        </button>
        <button
          className="u5-btn u5-btn-secondary"
          aria-pressed={mode === 'entities'}
          onClick={() => setMode('entities')}
        >
          实体 {data.entities.length}
        </button>
      </div>
      {mode === 'entities' ? (
        <Explorer data={data} tab="全部设备" initialArea="" />
      ) : (
        <section className={'u5-panel ' + styles.panel}>
          {selected ? (
            <>
              <header className={styles.head}>
                <b>{data.directory.find((d) => d.id === selected)?.name}</b>
                <button onClick={() => setSelected('')}>返回设备目录</button>
              </header>
              <Rows data={data} items={data.entities.filter((e) => e.deviceId === selected)} />
            </>
          ) : (
            <>
              <header className={styles.head}>
                <h2 className="u5-sec-title">设备目录 · {directory.length}</h2>
                <button
                  onClick={() => {
                    setArea('');
                    setQuery('');
                  }}
                >
                  重置筛选
                </button>
              </header>
              <div className={styles.filters}>
                <input
                  className="u5-input"
                  aria-label="搜索设备"
                  placeholder="搜索设备、型号或区域"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <select
                  className={styles.select}
                  aria-label="房间"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                >
                  <option value="">全部区域</option>
                  {areas.map((a) => (
                    <option key={a}>{a}</option>
                  ))}
                </select>
              </div>
              <div className={styles.directory}>
                {directory.map((d) => {
                  const group = grouped.get(d.id) ?? [];
                  const count = group.filter((e) => ids.has(e.id)).length;
                  const main = group.find(
                    (e) =>
                      [
                        'light',
                        'climate',
                        'fan',
                        'cover',
                        'humidifier',
                        'vacuum',
                        'water_heater',
                        'media_player',
                      ].includes(e.domain) && !e.name.includes('指示灯'),
                  );
                  return (
                    <button
                      className="u5-tile-soft"
                      key={d.id}
                      disabled={!group.length}
                      onClick={() => {
                        setSelected(d.id);
                        window.scrollTo(0, 0);
                      }}
                    >
                      <span>
                        <small>{d.area}</small>
                        {count > 0 && (
                          <span className={styles.tag} data-level="核实">
                            {count} 项待办
                          </span>
                        )}
                      </span>
                      <b>{d.name}</b>
                      <small>{[d.model, d.softwareVersion && '版本 ' + d.softwareVersion].filter(Boolean).join(' · ')}</small>
                      <span>
                        {main ? value(main) : ''}
                        <small>{group.length ? group.length + ' 个实体 →' : '暂无实体'}</small>
                      </span>
                    </button>
                  );
                })}
                {!directory.length && <p className={styles.note}>没有匹配设备。</p>}
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
