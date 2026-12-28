'use client';

import {
  ArrowUpRight,
  Check,
  CircleHelp,
  Fingerprint,
  GripVertical,
  Pause,
  Play,
  RadioTower,
  RotateCcw,
  Search,
  Server,
  SkipForward,
  Undo2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import Inspector from '@/app/admin/netdash/route-trace/inspector';
import RouteMap from '@/app/admin/netdash/route-trace/route-map';
import s from '@/app/admin/netdash/route-trace/trace.module.css';

import type { PointerEvent } from 'react';
import type { Panel, Selection } from '@/app/admin/netdash/route-trace/inspector';
import type { Edit } from '@/app/admin/netdash/route-trace/trace';
import type { RouteTraceResult, TraceProgress } from '@/app/server/netdash-route-trace.server';

interface Props {
  result?: RouteTraceResult;
  progress?: TraceProgress;
  paths: string[][];
  busy: boolean;
  writing: boolean;
  retry: () => void;
  active: boolean;
  onPanel?: (id: Panel) => void;
  onDevice?: (ip: string) => void;
  onEdit: (stage: Edit, group?: string) => void;
}

interface Drag {
  x: number;
  y: number;
  target: HTMLElement | null;
}

const PHASE_LABELS: Record<TraceProgress['phase'], string> = {
  router: '正在读取 OpenWrt 连接表与规则',
  dns: '正在核对 AdGuard Home 与 ChinaDNS-NG 应答',
  proxy: '正在探测 Fake-IP 代理连接',
  mixed: '正在通过 Mihomo 混合端口验证策略链',
  tls: '正在执行轻量 TLS 握手核对连接五元组',
  wan: '正在核对未标记连接与 WAN 默认路由',
};

/** 只展示本次探测的实际耗时，不伪造百分比。 */
function ScanRail({ progress }: Pick<Props, 'progress'>) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = performance.now();
    const timer = window.setInterval(() => setElapsed(performance.now() - started), 100);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className={s.scanRail} role="status">
      <span className={s.scanDomain}>{progress?.domain || 'OpenWrt'}</span>
      <div className={s.scanTrack} aria-hidden="true"><i /></div>
      <time className={s.scanTime}>{(elapsed / 1000).toFixed(1)} s</time>
    </div>
  );
}

function PendingReadings({ progress, busy }: Pick<Props, 'progress' | 'busy'>) {
  const phase = progress?.phase;
  const addresses = progress?.addresses;
  const groups = progress?.groups;
  const isProxy = phase === 'proxy' || phase === 'mixed';
  const hasProbe = phase === 'tls' || phase === 'wan' || isProxy;

  const cards = [
    {
      icon: Server,
      title: 'DNS 与分流解析',
      active: !addresses,
      value: addresses?.length ? `${addresses.length} 个入口地址` : busy ? '正在查询 DNS…' : 'AdGuard Home · ChinaDNS-NG',
      hint: addresses?.join(' · ') || '核对入口查询日志、过滤规则与 ChinaDNS-NG 直查结果',
    },
    {
      icon: Fingerprint,
      title: '连接与规则核验',
      active: hasProbe,
      value: progress?.attempts
        ? `TLS 核验 · 已试 ${progress.attempts} 个地址`
        : isProxy
          ? '匹配 Fake-IP 策略链'
          : '核对实时连接证据',
      hint: isProxy ? '通过 Mihomo 控制器核对精确域名与规则链' : '优先读取实时连接，必要时对照轻量 TLS 握手',
    },
    {
      icon: RadioTower,
      title: '实际出口判定',
      active: phase === 'wan' || phase === 'mixed',
      value: phase === 'wan' ? '核对 WAN 接口路由' : phase === 'mixed' ? '读取策略组与节点' : '等待实测路径证据',
      hint: '严格区分宽带直连（实测/国内规则）与 Mihomo 代理出口节点',
    },
  ];

  return (
    <>
      <div className={s.scannersGrid}>
        {cards.map(({ icon: Icon, title, value, active, hint }) => (
          <div key={title} className={s.scannerCard} data-scanning={busy && active}>
            <span className={s.cardKicker}><Icon size={15} />{title}</span>
            <strong className={s.cardValue}>{value}</strong>
            <small className={s.cardHint}>{hint}</small>
          </div>
        ))}
      </div>

      {busy && (
        <section className={s.pendingGroupsCard} aria-busy="true">
          <div className={s.groupsCaption}>
            Mihomo 策略组
            <small>{groups?.length ? `已读出 ${groups.length} 组` : '读取中…'}</small>
          </div>
          <div className={s.groupsGrid}>
            {(groups?.length ? groups : Array.from({ length: 8 }, () => '')).map((group, i) => (
              <span key={group || i} className={s.pendingChip}>{group}</span>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

export default function Topology({
  result,
  progress,
  paths,
  busy,
  writing,
  retry,
  active,
  onEdit,
  onPanel,
  onDevice,
}: Props) {
  const groupPanelRef = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [index, setIndex] = useState(0);
  const needsDnsForProxy = Boolean(
    result && (result.directRule === 'chn' || result.dnsRule.startsWith('未命中 gfwlist')),
  );
  const [dualOverride, setDualOverride] = useState<boolean | null>(null);
  const dual = dualOverride ?? needsDnsForProxy;
  const [groupQuery, setGroupQuery] = useState('');
  const [drag, setDrag] = useState<Drag | null>(null);

  const safeIndex = index < paths.length ? index : 0;
  const path = paths[safeIndex] ?? [];
  const groups = useMemo(
    () => [...(result?.groups ?? [])].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    [result?.groups],
  );
  const filteredGroups = useMemo(() => {
    const q = groupQuery.trim().toLowerCase();
    return q ? groups.filter(item => item.toLowerCase().includes(q)) : groups;
  }, [groups, groupQuery]);

  const ng = result?.dnsTopology?.chinaDns;
  const answer = ng?.answer;
  const isLive = path.length > 0;
  const direct = result?.direct;
  const ruleDirect = !direct && !isLive && result?.directRule === 'chn';
  const isDirect = !!direct || ruleDirect;

  const [step, setStep] = useState(0);
  const [paused, setPaused] = useState(false);
  const last = 4 + (direct ? 1 : path.length);
  const finished = step >= last;
  const stages = [
    '发起只读请求',
    '检查 AdGuard Home',
    '核对 ChinaDNS-NG',
    '读取 DNS 应答',
    '判定路由分流',
    ...path.map((_, i) => (i + 1 === path.length ? '抵达实际出口节点' : '追踪 Mihomo 策略组')),
  ];

  // 只回放本次已采集快照；切换路径、暂停或重播绝不再次请求路由器。
  useEffect(() => {
    if (!result || !active || selection || paused || finished || drag) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const delayMs = reduced ? 0 : 460;
    const timer = window.setTimeout(() => setStep(delayMs ? step + 1 : last), delayMs);
    return () => window.clearTimeout(timer);
  }, [result, step, last, paused, finished, drag, selection, active]);

  function chooseGroup() {
    groupPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    groupPanelRef.current?.querySelector('button')?.focus({ preventScroll: true });
  }

  function replay(nextIndex: number) {
    setIndex(nextIndex);
    setPaused(false);
    setStep(0);
  }

  const canSeeAnswer = step >= 3 && !!answer;
  const hasExit = isDirect || isLive;
  const matchedEntry = result?.evidence?.matches.find(item => JSON.stringify(item.path) === JSON.stringify(path));
  const rule = matchedEntry?.rule;
  const exit = direct?.wan || path.at(-1);
  const exitHealth = !isDirect && exit ? result?.evidence?.nodes.find(node => node.name === exit) : undefined;
  const frozen = paused || !!drag || !!selection;

  const entryFailure = result?.notes.find(note => note.startsWith('LAN DNS 补查未'));
  const missingReason = result?.probe?.reason || entryFailure?.replace(/^LAN DNS /, '入口 DNS ') || (
    result?.notes.includes('活跃连接未确认')
      ? 'Mihomo 连接表暂不可用，请检查控制器状态。'
      : !answer
        ? '未取得 ChinaDNS-NG 的独立直查应答。'
        : !result?.addresses.some(ip => answer.addresses.includes(ip))
          ? '入口 DNS 与 ChinaDNS-NG 未返回共同的 IPv4 地址。'
          : result.notes.some(note => note.includes('TLS 预连接'))
            ? '已尝试 TLS 预连接，Mihomo 未返回同域名活跃连接。'
            : '未捕获同域名活跃连接，当前解析地址不符合主动探测条件。'
  );

  function movePointer(event: PointerEvent<HTMLElement>, finish = false) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { clientX: x, clientY: y } = event;
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop]:enabled') ?? null;
    if (finish) {
      setDrag(null);
      if (!target || !event.currentTarget.closest('[data-dragging]')?.contains(target)) return;
      const { stage, group } = target.dataset;
      if (stage === 'choose') chooseGroup();
      else if (stage === 'policy' || stage === 'dual' || stage === 'remove' || stage === 'dns') {
        onEdit(stage, group);
      }
    } else {
      setDrag({ x, y, target });
      if (y > window.innerHeight - 48 || y < 48) {
        window.scrollBy(0, y < 48 ? -16 : 16);
      }
    }
  }

  const dragHandle = {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (!result || writing || event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ x: event.clientX, y: event.clientY, target: null });
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => movePointer(event),
    onPointerUp: (event: PointerEvent<HTMLElement>) => movePointer(event, true),
    onLostPointerCapture: () => setDrag(null),
  };

  function dropProps(id: string, stage: Edit | 'choose', group?: string, details?: Selection) {
    return {
      'data-drop': result && !writing ? id : undefined,
      'data-stage': stage,
      'data-group': group,
      'data-hover': drag?.target?.dataset.drop === id,
      disabled: !result || writing
        || (id === 'dns-node' && step < 2)
        || (id === 'mihomo' && step < 4)
        || (id.startsWith('hop') && step < 5 + Number(id.slice(3))),
      onClick: () => {
        if (details) setSelection(details);
        else if (stage !== 'choose') onEdit(stage, group);
      },
    };
  }

  const policyStage: Edit = dual ? 'dual' : 'policy';

  const verdictTone = !result
    ? (busy ? 'busy' : 'idle')
    : !finished
      ? 'busy'
      : isDirect
        ? 'wan'
        : isLive
          ? 'proxy'
          : 'missing';

  const verdictText = !result
    ? (busy ? PHASE_LABELS[progress?.phase ?? 'router'] : '等待追踪')
    : finished
      ? direct
        ? `宽带直连 · ${direct.wan}`
        : ruleDirect
          ? '宽带直连 · 国内规则 (chn)'
          : isLive
            ? `${result.proxyProbe ? 'Mihomo 主动探测' : 'Mihomo 代理分流'} · ${exit}`
            : '尚缺出口证据'
      : `${paused ? '已暂停' : stages[step] ?? '核对路径'} · ${step + 1} / ${last + 1}`;

  return (
    <div data-dragging={!!drag} className={s.surface}>
      {result && active && selection && (
        <Inspector
          result={result}
          selection={selection}
          path={path}
          onClose={() => setSelection(null)}
          onPanel={onPanel}
          onDevice={onDevice}
          onGroup={chooseGroup}
        />
      )}

      {/* 链路拓扑舞台卡片 */}
      <section className={s.stageCard} aria-label="分流链路拓扑图">
        <header className={s.stageHead}>
          <div className={s.verdict} data-tone={verdictTone} role="status">
            <span className={s.verdictDot} aria-hidden="true" />
            <span>{verdictText}</span>
            {result && finished && direct && (
              <span className={s.verdictSub}>TLS {direct.tlsMs} ms</span>
            )}
            {result && finished && exitHealth?.delay && (
              <span className={s.verdictSub}>{exitHealth.delay} ms</span>
            )}
          </div>

          <div className={s.stageMeta}>
            {result && paths.length > 1 && (
              <div className={s.pathTabs} role="group" aria-label="切换实测路径">
                {paths.map((_, i) => (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={safeIndex === i}
                    onClick={() => replay(i)}
                  >
                    路径 {i + 1}
                  </button>
                ))}
              </div>
            )}
          </div>
        </header>

        <RouteMap
          result={result}
          progress={progress}
          active={active}
          path={path}
          step={step}
          paused={frozen}
          busy={busy}
          handle={dragHandle}
          drop={dropProps}
          policyStage={policyStage}
          inspect={setSelection}
        />

        {result && (
          <div className={s.playerBar}>
            <button
              type="button"
              onClick={() => (finished ? replay(safeIndex) : setPaused(!paused))}
            >
              {finished ? <RotateCcw size={14} /> : paused ? <Play size={14} /> : <Pause size={14} />}
              {finished ? '重播路径' : paused ? '继续' : '暂停'}
            </button>
            <input
              type="range"
              min={0}
              max={last}
              value={Math.min(step, last)}
              aria-label="回放进度"
              onChange={event => {
                const nextStep = Number(event.target.value);
                setStep(nextStep);
                setPaused(nextStep < last);
              }}
            />
            {!finished && (
              <button type="button" onClick={() => { setStep(last); setPaused(false); }}>
                <SkipForward size={14} />
                跳过
              </button>
            )}
            <span className={s.playerStep}>{finished ? '回放完成' : `${step + 1} / ${last + 1}`}</span>
          </div>
        )}

        {!result && !busy && (
          <div className={s.idleBar}>
            输入域名或点击上方常用站点，逐跳查看 AdGuard Home、ChinaDNS-NG 与 Mihomo 实测路径。
          </div>
        )}
        {busy && <ScanRail progress={progress} />}
      </section>

      {/* 空闲或扫描中：展示三联进度卡与策略组占位 */}
      {!result && <PendingReadings busy={busy} progress={progress} />}

      {/* 追踪完成后：三联核心解读卡 */}
      {result && (
        <div className={s.readingsGrid}>
          <button
            type="button"
            className={s.readingCard}
            disabled={step < 3}
            onClick={() => setSelection({ panel: 'chinadns' })}
          >
            <span className={s.cardKicker}>
              <Server size={15} />
              DNS 与 ChinaDNS-NG 直查
              <ArrowUpRight size={14} className={s.cardKickerArrow} />
            </span>
            <strong className={`${s.cardValue} ${canSeeAnswer ? s.cardValueMono : ''}`}>
              {canSeeAnswer
                ? answer.cnames.join(' → ') || answer.addresses[0]
                : step < 3
                  ? '正在解析…'
                  : result.addresses[0] || '未取得应答'}
            </strong>
            <small className={s.cardHint}>
              {canSeeAnswer && (answer.cnames.length > 0 || answer.addresses.length > 1)
                ? answer.addresses.join(' · ')
                : result.dnsRule || '绕过 ADG 直查 NG，虚线表示未确认转发'}
            </small>
            {canSeeAnswer && (
              <div className={s.cardTags}>
                {result.dnsTopology?.adguard?.cached && <span className={s.cardTag}>ADG 缓存命中</span>}
                {result.dnsTopology?.adguard?.forwardedToNg && <span className={s.cardTag}>ADG → NG</span>}
                {answer.ipv6Addresses && answer.ipv6Addresses.length > 0 && (
                  <span className={`${s.cardTag} ${s.cardTagWarn}`}>
                    IPv6 AAAA · {answer.ipv6Addresses.length} 条
                  </span>
                )}
              </div>
            )}
          </button>

          <button
            type="button"
            className={s.readingCard}
            disabled={!finished}
            onClick={() => setSelection({ panel: ruleDirect ? 'chinadns' : direct ? 'xiaomi' : 'nikki' })}
          >
            <span className={s.cardKicker}>
              <Fingerprint size={15} />
              {finished && isLive ? '命中规则与连接链' : ruleDirect ? '分流依据' : '连接核验'}
              <ArrowUpRight size={14} className={s.cardKickerArrow} />
            </span>
            <strong className={`${s.cardValue} ${finished && (isLive || direct) ? s.cardValueMono : ''}`}>
              {!finished
                ? '等待出口核验…'
                : direct
                  ? `TLS 握手 · ${direct.tlsMs} ms`
                  : ruleDirect
                    ? '未命中 gfwlist → 默认 chn'
                    : rule || (isLive ? '匹配同域名活跃连接' : '暂无匹配证据')}
            </strong>
            <small className={s.cardHint}>
              {!finished
                ? 'OpenWrt / Mihomo 连接表'
                : direct
                  ? (direct.viaTun ? '本机 TUN 外层连接已匹配 · TCP 443' : '连接五元组已匹配 · 未标记 · TCP 443')
                  : ruleDirect
                    ? '未检测到 Fake-IP 或 Mihomo 命中，按规则直连并跳过主动出口探测'
                    : isLive
                      ? path.join(' → ')
                      : missingReason}
            </small>
          </button>

          {finished && !hasExit ? (
            <button type="button" className={`${s.readingCard} ${s.unknownCard}`} onClick={retry}>
              <span className={s.cardKicker}>
                <CircleHelp size={15} />
                实际出口未确认
              </span>
              <strong className={s.cardValue}>
                重新探测
                <RotateCcw size={16} />
              </strong>
              <small className={s.cardHint}>重新读取 DNS、活跃连接表与 WAN 路由</small>
            </button>
          ) : (
            <button
              type="button"
              className={`${s.readingCard} ${s.egressCard}`}
              data-tone={finished ? (isDirect ? 'wan' : 'proxy') : undefined}
              disabled={!finished}
              onClick={() => setSelection(isDirect ? { panel: ruleDirect ? 'chinadns' : 'xiaomi' } : { panel: 'nikki', hop: exit })}
            >
              <span className={s.cardKicker}>
                <RadioTower size={15} />
                实际出口与节点
                <ArrowUpRight size={14} className={s.cardKickerArrow} />
              </span>
              <strong className={s.cardValue}>
                {finished
                  ? direct
                    ? `宽带直连 · ${direct.wan}`
                    : ruleDirect
                      ? '宽带直连'
                      : exit
                  : '正在判定出口…'}
              </strong>
              <small className={s.cardHint}>
                {!finished
                  ? '等待实测结果'
                  : direct
                    ? `目标服务器 · ${direct.address}:443`
                    : ruleDirect
                      ? '国内域名 · 未命中 gfwlist，直接走宽带出口'
                      : result.proxyProbe
                        ? '主动探测 · 已核对域名、源 IP 与源端口'
                        : 'Mihomo · 匹配同域名实时活跃连接'}
              </small>
              {finished && !isDirect && exitHealth && (
                <div className={s.cardTags}>
                  <span className={s.cardTag}>
                    {exitHealth.alive === false ? '控制器报告不可用' : '控制器报告可用'}
                  </span>
                  {exitHealth.delay && <span className={s.cardTag}>最近测速 {exitHealth.delay} ms</span>}
                </div>
              )}
            </button>
          )}
        </div>
      )}

      {/* 分流规则拖拽与编排工作台 */}
      {result && (
        <section className={s.rulesCard} aria-label="分流规则调整">
          <header className={s.rulesHead}>
            <div className={s.rulesTitle}>
              <h2>分流规则调整</h2>
              <span className={s.managedPill} data-has={!!result.managed}>
                托管规则：{result.managed || '无'}
              </span>
            </div>
            <label className={s.dualToggle}>
              <input
                type="checkbox"
                checked={dual}
                disabled={writing}
                onChange={event => setDualOverride(event.target.checked)}
              />
              选组时联动加入 ChinaDNS-NG GFW 列表
            </label>
          </header>

          <div className={s.dragToolbar}>
            <div className={s.handle} {...dragHandle} title="按住拖动到策略组或规则按钮">
              <GripVertical size={15} />
              <span>{result.domain}</span>
            </div>
            <span className={s.dragHint}>按住域名拖到下方目标，或直接点击目标打开变更预览</span>
            <div className={s.quickTargets}>
              <button
                type="button"
                className={s.actionTargetBtn}
                {...dropProps('dns', 'dns')}
              >
                <Server size={15} />
                ChinaDNS-NG · 加入 GFW 列表
              </button>
              {result.managed && (
                <button
                  type="button"
                  className={`${s.actionTargetBtn} ${s.removeTargetBtn}`}
                  {...dropProps('remove', 'remove')}
                >
                  <Undo2 size={15} />
                  撤销托管规则
                </button>
              )}
            </div>
          </div>

          <div className={s.groupsHeader}>
            <div className={s.groupsCaption}>
              Mihomo 策略组
              <small>
                {groups.length} 组 · {dual
                  ? (needsDnsForProxy ? '当前走国内直连，选组将自动联动写入 GFW 列表' : '联动写入 DNS + 策略')
                  : '仅修改 Mihomo 策略'}
              </small>
            </div>
            {groups.length > 8 && (
              <label className={s.groupFilterBox}>
                <Search size={13} aria-hidden="true" />
                <input
                  type="search"
                  data-inset-input
                  data-1p-ignore
                  value={groupQuery}
                  onChange={event => setGroupQuery(event.target.value)}
                  placeholder="筛选策略组…"
                  aria-label="筛选 Mihomo 策略组"
                />
              </label>
            )}
          </div>

          <div className={s.groupsGrid} ref={groupPanelRef}>
            {filteredGroups.map(group => {
              const isMatched = finished && path.includes(group);
              return (
                <button
                  key={group}
                  type="button"
                  className={s.groupBtn}
                  {...dropProps(`group-${group}`, policyStage, group)}
                  data-active={isMatched}
                  title={isMatched ? `${group}（当前实测命中）` : `点击或拖入以设置策略组：${group}`}
                >
                  {isMatched && <Check size={14} />}
                  <span>{group}</span>
                </button>
              );
            })}
            {!groups.length && <p className={s.rulesFootnote}>未读取到可用策略组。</p>}
            {groups.length > 0 && !filteredGroups.length && (
              <p className={s.rulesFootnote}>没有匹配「{groupQuery}」的策略组。</p>
            )}
          </div>

          <p className={s.rulesFootnote}>
            所有拖动与点击操作均会先打开预览确认弹窗，确认后写入 OpenWrt 并自动回读。仅修改 Mihomo 策略不会将宽带直连流量切入代理。
          </p>
        </section>
      )}

      {/* 拖拽悬浮指示胶囊 */}
      {drag && result && (
        <div className={s.ghost} style={{ left: drag.x, top: drag.y }}>
          <GripVertical size={13} />
          <span>{result.domain}</span>
        </div>
      )}
    </div>
  );
}
