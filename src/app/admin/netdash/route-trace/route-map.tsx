'use client';

import {
  CircleHelp,
  Globe2,
  GripVertical,
  Layers,
  Network,
  RadioTower,
  Router,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import s from '@/app/admin/netdash/route-trace/trace.module.css';

import type { ButtonHTMLAttributes, HTMLAttributes } from 'react';
import type { Selection } from '@/app/admin/netdash/route-trace/inspector';
import type { Edit } from '@/app/admin/netdash/route-trace/trace';
import type { RouteTraceResult, TraceProgress } from '@/app/server/netdash-route-trace.server';

interface Props {
  active: boolean;
  busy: boolean;
  progress?: TraceProgress;
  paused: boolean;
  step: number;
  result?: RouteTraceResult;
  path: string[];
  handle: HTMLAttributes<HTMLElement>;
  drop: (id: string, stage: Edit | 'choose', group?: string, details?: Selection) => ButtonHTMLAttributes<HTMLButtonElement>;
  policyStage: Edit;
  inspect: (selection: Selection) => void;
}

interface Position {
  x: number;
  y: number;
}

type Tone = 'dns' | 'wan' | 'proxy';

interface Station extends Position {
  id: string;
  role: string;
  name: string;
  detail: string;
  icon: typeof Server;
  tone: Tone;
  at: number;
  seen: boolean;
  mono?: boolean;
  wideMobile?: boolean;
  badge?: { text: string; ok?: boolean };
  action?: ButtonHTMLAttributes<HTMLButtonElement>;
}

const DESKTOP_HOP_COLS = [90.5, 72.5, 55, 37.5] as const;

function desktopHopPosition(index: number): Position {
  if (index === 0) return { x: 90.5, y: 236 };
  const extra = index - 1;
  const row = Math.floor(extra / 4) + 1;
  const col = extra % 4;
  const x = row % 2 === 1 ? DESKTOP_HOP_COLS[col] : DESKTOP_HOP_COLS[3 - col];
  return { x, y: 236 + row * 126 };
}

/** 节点卡片与 SVG 连线共享精确坐标系；宽屏按工程链路展开并蛇形折行，窄屏纵向流水线展开。 */
export default function RouteMap({
  active,
  busy,
  progress,
  paused,
  step,
  result,
  path,
  handle,
  drop,
  policyStage,
  inspect,
}: Props) {
  const mapRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setNarrow(entry.contentRect.width < 860);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { adguard: adg, chinaDns: ng } = result?.dnsTopology ?? {};
  const direct = result?.direct;
  const answer = ng?.answer;
  const live = path.length > 0;
  const ruleDirect = !direct && !live && result?.directRule === 'chn';
  const isDirect = !!direct || ruleDirect;
  const hasBothTails = !!direct && live;

  const point = (x: number, y: number, mx: number, my: number): Position => (narrow ? { x: mx, y: my } : { x, y });
  const origin = point(8.5, 156, 50, 56);
  const core = point(55, 156, 50, 280);

  const extraDesktopRows = path.length > 1 ? Math.ceil((path.length - 1) / 4) : 0;
  const mobileTailCount = Math.max(path.length, direct ? 1 : 0);
  const height = narrow ? 472 + mobileTailCount * 108 : 324 + extraDesktopRows * 126;

  const positionStyle = ({ x, y }: Position) => ({ left: `${x}%`, top: `${y}px` });
  const nodeHealth = (name: string) => result?.evidence?.nodes.find(node => node.name === name);

  const adgStation: Station = {
    id: 'adg',
    ...point(24, 156, 27, 168),
    role: 'DNS 入口',
    name: adg || busy ? 'AdGuard Home' : 'DNS 入口',
    detail: adg?.cached
      ? '缓存命中'
      : adg?.forwardedToNg
        ? '已转发至 NG'
        : adg?.observed
          ? '收到查询'
          : adg
            ? '无匹配日志'
            : '未连接 ADG',
    icon: ShieldCheck,
    tone: 'dns',
    at: 1,
    seen: !!adg?.observed,
    badge: adg?.observed ? { text: adg.cached ? '缓存' : '已捕获', ok: true } : undefined,
    action: { onClick: () => inspect({ panel: 'adguard' }) },
  };

  const ngStation: Station = {
    id: 'ng',
    ...point(39.5, 156, 73, 168),
    role: 'DNS 分流',
    name: 'ChinaDNS-NG',
    detail: answer
      ? result?.directRule === 'chn'
        ? '默认 chn 直连'
        : '独立直查有应答'
      : ng
        ? '未取得应答'
        : '未读取配置',
    icon: Server,
    tone: 'dns',
    at: 2,
    seen: !!answer || !!adg?.forwardedToNg,
    badge: ng ? { text: ng.running ? '运行中' : '已停止', ok: ng.running } : undefined,
    action: drop('dns-node', 'dns', undefined, { panel: 'chinadns' }),
  };

  const wanStation: Station = {
    id: 'wan',
    ...point(72.5, 76, 27, 396),
    role: '直连出口',
    name: '宽带直连',
    detail: direct ? `${direct.wan} · ${direct.tlsMs} ms` : ruleDirect ? '国内规则（跳过探测）' : live ? '未经过' : '待核验',
    icon: RadioTower,
    tone: 'wan',
    at: 4,
    seen: isDirect,
    badge: direct ? { text: `${direct.tlsMs} ms`, ok: true } : ruleDirect ? { text: 'chn', ok: true } : undefined,
    action: { onClick: () => inspect({ panel: 'xiaomi' }) },
  };

  const proxyStation: Station = {
    id: 'proxy',
    ...point(72.5, 236, 73, 396),
    role: '代理内核',
    name: 'Mihomo',
    detail: live
      ? (result?.proxyProbe ? '主动探测命中' : `策略分流 · ${path.length} 跳`)
      : isDirect
        ? '未经过'
        : '待核验',
    icon: Router,
    tone: 'proxy',
    at: 4,
    seen: live,
    badge: live ? { text: result?.proxyProbe ? '实测' : '活跃', ok: true } : undefined,
    action: drop('mihomo', 'choose', undefined, { panel: 'nikki' }),
  };

  const targetStation: Station | undefined = direct
    ? {
        id: 'wan-target',
        ...point(90.5, 76, hasBothTails ? 27 : 50, 512),
        role: '目标服务器',
        name: direct.address,
        detail: direct.viaTun ? 'TCP 443 · TUN 外层匹配' : 'TCP 443 · 连接已匹配',
        icon: Globe2,
        tone: 'wan',
        at: 5,
        seen: true,
        mono: true,
        wideMobile: !hasBothTails,
        badge: { text: ':443', ok: true },
        action: { onClick: () => inspect({ panel: 'xiaomi' }) },
      }
    : undefined;

  const hops: Station[] = path.map((hop, index) => {
    const isGroup = !!result?.groups.includes(hop);
    const isLast = index === path.length - 1;
    const health = nodeHealth(hop);
    const selection: Selection = { panel: 'nikki', hop };
    const pos = narrow
      ? { x: hasBothTails ? 73 : 50, y: 512 + index * 108 }
      : desktopHopPosition(index);

    const badge = health?.delay
      ? { text: `${health.delay} ms`, ok: health.alive !== false }
      : health?.alive != null
        ? { text: health.alive ? '可用' : '不可用', ok: health.alive }
        : undefined;

    return {
      id: `hop-${index}`,
      ...pos,
      role: isGroup ? '策略组' : hop === 'DIRECT' ? '直出动作' : isLast ? '出口节点' : `跳点 ${index + 1}`,
      name: hop,
      detail: isGroup
        ? '拖入域名可改规则'
        : hop === 'DIRECT'
          ? 'Mihomo 直连放行'
          : isLast
            ? '实际出口节点'
            : '中间策略链',
      icon: isGroup ? Layers : RadioTower,
      tone: 'proxy',
      at: 5 + index,
      seen: true,
      wideMobile: !hasBothTails,
      badge,
      action: isGroup ? drop(`hop${index}`, policyStage, hop, selection) : { onClick: () => inspect(selection) },
    };
  });

  function renderEdge(key: string, from: Position, to: Position, tone: Tone, at: number, observed: boolean) {
    const x1 = from.x * 10;
    const x2 = to.x * 10;
    const y1 = from.y;
    const y2 = to.y;
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    let d: string;
    if (Math.abs(x1 - x2) < 0.5 || Math.abs(y1 - y2) < 0.5) {
      d = `M ${x1} ${y1} L ${x2} ${y2}`;
    } else if (narrow) {
      d = `M ${x1} ${y1} C ${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
    } else {
      d = `M ${x1} ${y1} C ${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
    }
    const lit = !!result && step >= at - 1 && observed;
    return (
      <g key={key} data-tone={tone} data-lit={lit}>
        <path d={d} className={s.track} />
        {busy && <path d={d} pathLength={100} className={s.scout} style={{ animationDelay: `${(at - 1) * 0.2}s` }} />}
        {lit && (
          <>
            <path d={d} pathLength={100} className={s.beam} />
            <path d={d} pathLength={100} className={s.packet} />
          </>
        )}
      </g>
    );
  }

  const answerLit = !!result && step >= 3 && !!answer;
  const stations: Station[] = [adgStation, ngStation, wanStation, proxyStation, ...(targetStation ? [targetStation] : []), ...hops];

  return (
    <div
      ref={mapRef}
      className={s.map}
      style={{ height }}
      aria-busy={busy}
      data-narrow={narrow}
      data-paused={paused || !active}
    >
      <svg className={s.circuit} viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" aria-hidden="true">
        {renderEdge('origin-adg', origin, adgStation, 'dns', 1, !!adg?.observed)}
        {renderEdge('adg-ng', adgStation, ngStation, 'dns', 2, !!adg?.forwardedToNg)}
        {renderEdge('ng-core', ngStation, core, 'dns', 3, !!answer)}
        {renderEdge('core-wan', core, wanStation, 'wan', 4, isDirect)}
        {renderEdge('core-proxy', core, proxyStation, 'proxy', 4, live)}
        {targetStation && renderEdge('wan-target', wanStation, targetStation, 'wan', 5, true)}
        {hops.map((hop, index) => renderEdge(`hop-edge-${index}`, hops[index - 1] ?? proxyStation, hop, 'proxy', hop.at, true))}
      </svg>

      {/* 起点：目标域名（结果就绪后可直接按住拖拽改规则） */}
      <div className={`${s.nodeWrap} ${s.origin}`} style={positionStyle(origin)} data-wide-mobile="true">
        <div
          className={`${s.nodeCard} ${s.originCard}`}
          data-lit={!!result}
          data-mono="true"
          data-ready={!!result}
          title={result ? `${result.domain} · 按住拖动到目标改规则` : progress?.domain || '目标域名'}
          {...handle}
        >
          <div className={s.nodeTop}>
            <span className={s.nodeRole}>
              <span className={s.nodeIcon}><Globe2 size={12} /></span>
              请求起点
            </span>
            {result && <span className={s.nodeBadge}><GripVertical size={10} />可拖</span>}
          </div>
          <strong className={s.nodeTitle}>{result?.domain || progress?.domain || '目标域名'}</strong>
          <small className={s.nodeSub}>
            {result ? '按住拖到策略组或 NG' : busy ? '正在采样中…' : '输入域名发起只读追踪'}
          </small>
        </div>
      </div>

      {/* DNS 应答汇总枢纽节点 */}
      <div className={s.nodeWrap} style={positionStyle(core)} data-tone="dns" data-wide-mobile="true">
        <button
          type="button"
          className={s.nodeCard}
          data-lit={answerLit}
          data-dim={!!result && step >= 3 && !answer}
          disabled={!result || step < 3}
          onClick={() => inspect({ panel: 'chinadns' })}
          aria-label="查看 DNS 应答详情"
          title={answer ? `A 记录：${answer.addresses.join(' · ')}` : 'DNS 应答详情'}
        >
          <div className={s.nodeTop}>
            <span className={s.nodeRole}>
              <span className={s.nodeIcon}>
                {step >= 3 && !answer ? <CircleHelp size={12} /> : <Network size={12} />}
              </span>
              DNS 应答
            </span>
            {answerLit && answer.ipv6Addresses && answer.ipv6Addresses.length > 0 && (
              <span className={s.nodeBadge}>AAAA</span>
            )}
          </div>
          {answerLit ? (
            <div className={s.answerCount}>
              <b>{answer.addresses.length}</b>
              <span>个 A 记录</span>
            </div>
          ) : (
            <strong className={s.nodeTitle}>
              {busy ? '核验应答中' : result && step >= 3 ? '未取得应答' : '等待应答'}
            </strong>
          )}
          <small className={s.nodeSub}>
            {answerLit
              ? answer.addresses[0] || answer.cnames[0] || '查看详情'
              : result && step >= 3
                ? (result.addresses[0] ? `入口 ${result.addresses[0]}` : '点击查看排查信息')
                : '汇总解析结果'}
          </small>
        </button>
      </div>

      {/* 各链路节点卡片 */}
      {stations.map(({ icon: Icon, ...node }) => {
        const visible = !!result && step >= node.at;
        const arriving = !!result && step === node.at - 1;
        if (node.at > 4 && !visible && !arriving) return null;
        const lit = visible && node.seen;
        const dim = visible && !node.seen;
        return (
          <div
            key={node.id}
            className={s.nodeWrap}
            style={positionStyle(node)}
            data-tone={node.tone}
            data-wide-mobile={node.wideMobile ? 'true' : undefined}
          >
            <button
              type="button"
              className={s.nodeCard}
              data-lit={lit}
              data-dim={dim}
              data-mono={node.mono ? 'true' : undefined}
              title={visible ? `${node.name} · ${node.detail}` : undefined}
              {...node.action}
              disabled={!visible || node.action?.disabled}
            >
              <div className={s.nodeTop}>
                <span className={s.nodeRole}>
                  <span className={s.nodeIcon}><Icon size={12} /></span>
                  {node.role}
                </span>
                {visible && node.badge && (
                  <span className={s.nodeBadge} data-ok={node.badge.ok}>
                    {node.badge.text}
                  </span>
                )}
              </div>
              <strong className={s.nodeTitle}>{node.at <= 4 || visible ? node.name : '…'}</strong>
              <small className={s.nodeSub}>
                {visible
                  ? node.detail
                  : busy
                    ? (node.at <= 2 ? '正在核对…' : '等待出口证据')
                    : node.at <= 4
                      ? '等待追踪'
                      : ''}
              </small>
            </button>
          </div>
        );
      })}
    </div>
  );
}
