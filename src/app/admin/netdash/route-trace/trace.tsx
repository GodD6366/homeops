'use client';

import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  MonitorSmartphone,
  Radar,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import Topology from '@/app/admin/netdash/route-trace/topology';
import s from '@/app/admin/netdash/route-trace/trace.module.css';

import type { Panel } from '@/app/admin/netdash/route-trace/inspector';
import type { RouteTraceResult, TraceEvent, TraceProgress } from '@/app/server/netdash-route-trace.server';

const ACTIONS = {
  dual: '加入 ChinaDNS-NG 的 GFW 列表并设置 Mihomo 策略',
  dns: '仅加入 ChinaDNS-NG 的 GFW 列表',
  policy: '仅设置 Mihomo 策略规则',
  remove: '撤销本工具为此域名管理的规则',
} as const;

export type Edit = keyof typeof ACTIONS;

const LIVE_PREFIX = '活跃连接：';

const DEFAULT_SHORTCUTS = [
  { name: 'YouTube', host: 'youtube.com' },
  { name: 'Google', host: 'www.google.com' },
  { name: '哔哩哔哩', host: 'www.bilibili.com' },
];

/** 仅接受 homeops.trace 从 /connections 返回的同域名实测链，不依据静态规则虚构路径。 */
function observedPaths(result: RouteTraceResult): string[][] {
  if (!result.policy.startsWith(LIVE_PREFIX)) return [];
  return result.policy
    .slice(LIVE_PREFIX.length)
    .split('；')
    .map(path => path.split(' → '))
    .filter(path => path.every(Boolean));
}

function pathText(trace: RouteTraceResult): string {
  return trace.direct
    ? `宽带直连 · ${trace.direct.wan} · ${trace.direct.address}`
    : observedPaths(trace).map(path => path.join(' → ')).join('；')
      || (trace.directRule === 'chn' ? '宽带直连（国内规则）' : '出口未确认');
}

function isDirectByChinaDns(trace: RouteTraceResult): boolean {
  return trace.directRule === 'chn' || trace.dnsRule.startsWith('未命中 gfwlist');
}

function hasWriteChange(prev: RouteTraceResult | undefined, next: RouteTraceResult): boolean {
  if (next.writeMeta?.unchanged) return false;
  if (!prev) return true;
  const prevNg = prev.dnsTopology?.chinaDns?.answer?.addresses.join(',') ?? '';
  const nextNg = next.dnsTopology?.chinaDns?.answer?.addresses.join(',') ?? '';
  return (
    prev.managed !== next.managed
    || prev.dnsRule !== next.dnsRule
    || prevNg !== nextNg
    || pathText(prev) !== pathText(next)
  );
}

async function requestTrace(
  domain: string,
  stage: Edit | 'inspect',
  policy: string,
  update: (event: TraceProgress) => void,
  signal?: AbortSignal,
): Promise<RouteTraceResult> {
  const response = await fetch('/api/netdash/route-trace', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: stage === 'inspect' ? 'application/x-ndjson' : 'application/json',
    },
    body: JSON.stringify({ domain, stage, policy }),
  });

  if (response.ok && response.body && response.headers.get('content-type')?.includes('application/x-ndjson')) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (buffer + value).split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line) continue;
          const event: TraceEvent = JSON.parse(line);
          if ('error' in event) throw new Error(event.error);
          if ('result' in event) return event.result;
          update(event.progress);
        }
      }
      throw new Error('链路采样中断，请重新追踪');
    } finally {
      reader.releaseLock();
    }
  }

  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error || !data?.domain) {
    throw new Error(data?.error || `无法读取链路（HTTP ${response.status}）`);
  }
  return data;
}

interface Snapshot {
  result: RouteTraceResult;
  paths: string[][];
  time: string;
}

interface TraceProps {
  embedded?: boolean;
  onBack?: () => void;
  active?: boolean;
  initialDomain?: string;
  initialGroup?: string;
  clientIp?: string;
  shortcuts?: { name: string; host: string }[];
  onDevice?: (ip: string) => void;
  onPanel?: (panel: Panel) => void;
  /** @deprecated 已按新版规范移除 AI 入口，仅保留可选签名兼容经典版调用方。 */
  onAsk?: (question: string) => void;
  onWritten?: () => void;
}

interface Change {
  stage: Edit;
  policy: string;
}

interface ConfirmProps {
  result: RouteTraceResult;
  change: Change;
  cancel: () => void;
  apply: () => void;
}

function plannedRuleText(change: Change): string {
  if (change.stage === 'remove') return '无（移除托管规则，交由默认规则决定）';
  if (change.stage === 'dns') return 'ChinaDNS-NG GFW 列表';
  if (change.stage === 'policy') return `Mihomo 策略 → ${change.policy}`;
  return `ChinaDNS-NG GFW 列表 + Mihomo 策略 → ${change.policy}`;
}

function ConfirmChange({ result, change, cancel, apply }: ConfirmProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const isRemove = change.stage === 'remove';

  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    if (!element.open) element.showModal();
    return () => {
      if (element.open) element.close();
    };
  }, []);

  return (
    <dialog
      className={s.dialog}
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        cancel();
      }}
    >
      <div className={s.dialogInner}>
        <header className={s.dialogHeader}>
          <span className={s.dialogEyebrow}>写入前预览确认 · 写入后自动回读</span>
          <button type="button" className={s.dialogClose} onClick={cancel} aria-label="取消修改">
            <X size={16} />
          </button>
        </header>

        <h1 id={titleId} className={s.dialogTitle}>
          {isRemove ? '确认撤销分流托管规则' : '确认修改分流规则'}
        </h1>

        <dl className={s.dialogGrid}>
          <dt>目标域名</dt>
          <dd className={s.monoText}>{result.domain}</dd>
          <dt>当前托管规则</dt>
          <dd className={s.monoText}>{result.managed || '无'}</dd>
          <dt>当前观测出口</dt>
          <dd className={s.monoText}>{pathText(result)}</dd>
          <dt>将执行操作</dt>
          <dd>{ACTIONS[change.stage]}</dd>
          {change.policy && (
            <>
              <dt>目标策略组</dt>
              <dd className={s.monoText}>{change.policy}</dd>
            </>
          )}
          <dt>预期目标状态</dt>
          <dd className={s.monoText}>{plannedRuleText(change)}</dd>
          <dt>影响范围</dt>
          <dd>作用于该域名及所有子域，影响使用当前 OpenWrt 路由器的全部设备。</dd>
        </dl>

        {change.stage === 'policy' && (
          <div className={s.dialogWarning}>
            仅修改 Mihomo 策略组，不会改变 ChinaDNS-NG 分流；若域名目前走宽带直连，需勾选「联动 DNS」或先加入 GFW 列表。已建立的旧连接可能继续沿用旧出口。
          </div>
        )}
        {change.stage === 'remove' && (
          <div className={s.dialogWarning}>
            撤销后将移除本工具为此域名管理的规则，实际路由将交由路由器默认规则集决定。
          </div>
        )}

        <footer className={s.dialogFooter}>
          <button type="button" className="u5-btn u5-btn-secondary" onClick={cancel} autoFocus>
            取消
          </button>
          <button
            type="button"
            className={isRemove ? 'u5-btn u5-btn-danger-solid' : 'u5-btn u5-btn-primary'}
            onClick={apply}
          >
            {isRemove ? '确认撤销并回读' : '确认写入并回读'}
          </button>
        </footer>
      </div>
    </dialog>
  );
}

function CompareSummary({ trace, counterpart }: { trace: RouteTraceResult; counterpart?: RouteTraceResult }) {
  const ngIps = trace.dnsTopology?.chinaDns?.answer?.addresses.join(' · ') || '未取得';
  const prevNgIps = counterpart?.dnsTopology?.chinaDns?.answer?.addresses.join(' · ') || '未取得';
  const exit = pathText(trace);
  const prevExit = counterpart ? pathText(counterpart) : exit;

  return (
    <dl className={s.compareList}>
      <dt>托管规则</dt>
      <dd className={counterpart && trace.managed !== counterpart.managed ? s.compareChanged : undefined}>
        {trace.managed || '无'}
      </dd>
      <dt>ChinaDNS</dt>
      <dd className={counterpart && trace.dnsRule !== counterpart.dnsRule ? s.compareChanged : undefined}>
        {trace.dnsRule || '未知'}
      </dd>
      <dt>NG 应答</dt>
      <dd className={counterpart && ngIps !== prevNgIps ? s.compareChanged : undefined}>
        {ngIps}
      </dd>
      <dt>观测出口</dt>
      <dd className={counterpart && exit !== prevExit ? s.compareChanged : undefined}>
        {exit}
      </dd>
    </dl>
  );
}

export default function Trace({
  embedded,
  onBack,
  active = true,
  initialDomain = '',
  initialGroup,
  clientIp = '',
  shortcuts,
  onDevice,
  onPanel,
  onWritten,
}: TraceProps) {
  const proposedRef = useRef(initialGroup);
  const inspectAbortRef = useRef<AbortController | null>(null);
  const writingRef = useRef(false);

  const sites = shortcuts?.length ? shortcuts : DEFAULT_SHORTCUTS;

  const [input, setInput] = useState(() => (
    initialDomain.trim()
    || (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('domain')?.trim() ?? '' : '')
  ));
  const [prevInitialDomain, setPrevInitialDomain] = useState(initialDomain);
  if (initialDomain !== prevInitialDomain) {
    setPrevInitialDomain(initialDomain);
    if (initialDomain.trim()) setInput(initialDomain.trim());
  }

  const [fallbackClientIp] = useState(() => (
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('ip')?.trim() ?? '' : ''
  ));
  const [dismissedClientIp, setDismissedClientIp] = useState('');
  const sourceClientIp = clientIp.trim() || fallbackClientIp;
  const activeClientIp = sourceClientIp && sourceClientIp !== dismissedClientIp ? sourceClientIp : '';

  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [change, setChange] = useState<Change>();
  const [before, setBefore] = useState<RouteTraceResult>();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busyMode, setBusyMode] = useState<'inspect' | 'write' | ''>('');
  const [progress, setProgress] = useState<TraceProgress>();
  const [runId, setRunId] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [compareOutcome, setCompareOutcome] = useState<{ tone: 'ok' | 'warn'; badge: string } | null>(null);

  const result = snapshot?.result;
  const paths = snapshot?.paths ?? [];
  const isBusy = busyMode !== '';
  const isWriting = busyMode === 'write';

  const run = useCallback(async (
    stage: Edit | 'inspect',
    policy = '',
    hostOverride?: string,
    syncUrl = true,
  ) => {
    if (writingRef.current) return;
    const isInspect = stage === 'inspect';
    const domain = isInspect ? (hostOverride ?? input).trim() : result?.domain ?? '';
    if (!domain) return;

    if (!isInspect) {
      if ((stage === 'dual' || stage === 'policy') && !result?.groups.includes(policy)) return;
      if (stage === 'remove' && !result?.managed) return;
    }

    // 只读探测支持中止旧请求；写请求绝不中止或重发。
    inspectAbortRef.current?.abort();
    const controller = isInspect ? new AbortController() : undefined;
    if (controller) inspectAbortRef.current = controller;

    if (isInspect && syncUrl && typeof window !== 'undefined') {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('domain', domain);
      window.history.replaceState(null, '', nextUrl.pathname + nextUrl.search + nextUrl.hash);
    }

    const proposedGroup = proposedRef.current;
    proposedRef.current = undefined;
    setChange(undefined);
    setError('');
    setNotice(null);

    if (isInspect) {
      setBefore(undefined);
      setCompareOutcome(null);
      setSnapshot(null);
      setRunId(id => id + 1);
      setProgress(undefined);
      setBusyMode('inspect');
    } else {
      writingRef.current = true;
      setBusyMode('write');
    }

    try {
      // 写接口已在服务端执行 apply + inspect 回读，不能因未观察到连接而重发写请求。
      const next = await requestTrace(domain, stage, policy, setProgress, controller?.signal);
      if (controller?.signal.aborted) return;

      // 经典大盘拖动传入待确认分组时仅打开确认弹窗，绝不自动写入；URL 深链始终只读。
      if (isInspect && proposedGroup && next.domain === initialDomain) {
        if (next.groups.includes(proposedGroup)) {
          setChange({ stage: isDirectByChinaDns(next) ? 'dual' : 'policy', policy: proposedGroup });
        } else {
          setError('目标策略组已变化，请重新选择。');
        }
      }

      if (!isInspect) {
        if (next.domain !== domain) throw new Error('回读域名不一致');
        const changed = hasWriteChange(result, next);
        const stillDirect = isDirectByChinaDns(next);
        setBefore(result);
        setRunId(id => id + 1);
        onWritten?.();
        if (!changed) {
          setCompareOutcome({ tone: 'warn', badge: '回读无变化' });
          setNotice({
            tone: 'warn',
            text: stage === 'policy' && stillDirect
              ? '未发生变更：目标策略组与当前托管规则一致，且域名未命中 ChinaDNS-NG GFW 列表，实际流量仍走宽带直连。请勾选「选组时联动加入 ChinaDNS-NG GFW 列表」或点击「加入 GFW 列表」。'
              : stage === 'policy'
                ? '目标策略组与当前托管规则一致，路由器未执行新的写入。'
                : '路由器已完成回读，但托管规则与分流状态均未发生变化。',
          });
        } else if (stage === 'policy' && stillDirect) {
          setCompareOutcome({ tone: 'warn', badge: '策略已写 · 仍走直连' });
          setNotice({
            tone: 'warn',
            text: 'Mihomo 策略规则已写入并回读，但该域名当前未命中 ChinaDNS-NG GFW 列表，实际流量仍走宽带直连。如需切入代理，请点击「加入 GFW 列表」。',
          });
        } else {
          setCompareOutcome({ tone: 'ok', badge: 'OpenWrt 已回读确认' });
          setNotice({
            tone: 'ok',
            text: `路由器已写入并完成回读${next.writeMeta?.adguardCacheCleared ? '（已同步清理 AdGuard Home 缓存）' : ''}。已有连接可能沿用旧规则，请建立新连接后复查。`,
          });
        }
      }

      setSnapshot({
        result: next,
        paths: observedPaths(next),
        time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      });
    } catch (err) {
      if (controller?.signal.aborted) return;
      const baseMsg = err instanceof Error ? err.message : '请求失败';
      setError(isInspect ? baseMsg : `${baseMsg}。请先重新查询核对当前规则，不要重复提交。`);
    } finally {
      if (!isInspect) writingRef.current = false;
      if (!controller || inspectAbortRef.current === controller) {
        setBusyMode('');
        setProgress(undefined);
      }
    }
  }, [initialDomain, input, onWritten, result]);

  // 深链进入自动发起只读追踪；严格通过表单提交触发，卸载时中止未完成只读流。
  useEffect(() => {
    const queryDomain = initialDomain.trim()
      || (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('domain')?.trim() ?? '' : '');
    if (!queryDomain) return;
    const timer = window.setTimeout(() => formRef.current?.requestSubmit(), 0);
    return () => {
      window.clearTimeout(timer);
      inspectAbortRef.current?.abort();
    };
  }, [initialDomain]);

  function clearDeviceContext() {
    setDismissedClientIp(sourceClientIp);
    if (typeof window !== 'undefined') {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.delete('ip');
      window.history.replaceState(null, '', nextUrl.pathname + nextUrl.search + nextUrl.hash);
    }
  }

  const deviceMatches = useMemo(() => {
    if (!activeClientIp || !result?.evidence?.matches) return [];
    const matched = result.evidence.matches.filter(item => item.client === activeClientIp);
    const counts = new Map<string, number>();
    for (const item of matched) {
      const key = item.path.join(' → ');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].map(([pathLabel, count]) => ({ pathLabel, count }));
  }, [activeClientIp, result]);

  const ngAnswer = result?.dnsTopology?.chinaDns?.answer;

  return (
    <div className={s.page} data-embedded={embedded} data-active={active} data-busy={isBusy}>
      {change && active && result && (
        <ConfirmChange
          result={result}
          change={change}
          cancel={() => setChange(undefined)}
          apply={() => void run(change.stage, change.policy)}
        />
      )}

      {/* 顶部独立搜索工作卡片（保留突出视觉地位，不重复渲染「链路分析」大标题） */}
      <section className={s.toolbarCard} aria-label="域名链路查询">
        {(onBack || !embedded) && (
          <header className={s.toolbarHead}>
            <div className={s.titleGroup}>
              {onBack ? (
                <button type="button" className="u5-btn u5-btn-secondary" onClick={onBack} aria-label="返回实时大盘">
                  <ArrowLeft size={14} />
                  返回大盘
                </button>
              ) : (
                <Link className="u5-btn u5-btn-secondary" href="/admin/netdash/v2" aria-label="返回网络概览">
                  <ArrowLeft size={14} />
                  网络概览
                </Link>
              )}
            </div>

            <div className={s.modeMeta}>
              <span className={s.readonlyBadge}>
                <ShieldCheck size={12} />
                默认只读追踪 · 改规则需二次确认
              </span>
              {snapshot && <time className={s.timeBadge}>采样 {snapshot.time}</time>}
            </div>
          </header>
        )}

        <form
          ref={formRef}
          className={s.searchForm}
          onSubmit={event => {
            event.preventDefault();
            void run('inspect', '', input);
          }}
        >
          <Search size={15} className={s.searchIcon} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            aria-label="网址或域名"
            placeholder="输入域名或网址，核验 DNS、规则链与实际出口…"
            inputMode="url"
            enterKeyHint="go"
            autoCapitalize="none"
            spellCheck={false}
            autoComplete="off"
            data-inset-input
            data-1p-ignore
            value={input}
            disabled={isWriting}
            onChange={event => {
              setInput(event.target.value);
              setNotice(null);
              setError('');
            }}
          />
          {input && !isWriting && (
            <button
              type="button"
              className={s.clearInputBtn}
              aria-label="清空输入"
              onClick={() => {
                setInput('');
                setError('');
                setNotice(null);
                inputRef.current?.focus({ preventScroll: true });
              }}
            >
              <X size={14} />
            </button>
          )}
          <button
            type="submit"
            className={s.submitBtn}
            disabled={isBusy || !input.trim()}
          >
            {result && input.trim() === result.domain ? <RotateCcw size={13} /> : <Radar size={14} />}
            {busyMode === 'write'
              ? '写入回读中…'
              : busyMode === 'inspect'
                ? '追踪中…'
                : result && input.trim() === result.domain
                  ? '重新追踪'
                  : '追踪链路'}
          </button>
        </form>

        <div className={s.shortcutsRow}>
          {sites.map(({ name, host }) => (
            <button
              key={host}
              type="button"
              className={s.shortcutChip}
              data-selected={result?.domain === host}
              disabled={isBusy}
              title={host}
              onClick={() => {
                setInput(host);
                void run('inspect', '', host);
              }}
            >
              {name}
            </button>
          ))}
          <div className={s.shortcutsMeta}>
            {!onBack && embedded && (
              <>
                <span className={s.readonlyBadge}>
                  <ShieldCheck size={12} />
                  默认只读 · 改规则需二次确认
                </span>
                {snapshot && <time className={s.timeBadge}>采样 {snapshot.time}</time>}
              </>
            )}
            <span className={s.explain}>
              {result?.notes.find(note => note.startsWith('Demo ·')) ??
                '按全网同域名核对真实连接，必要时做轻量 TLS 握手，不请求网页内容。'}
            </span>
          </div>
        </div>
      </section>

      {/* 设备 IP 深链只读上下文条 */}
      {activeClientIp && (
        <div className={s.deviceBanner} role="region" aria-label="来源设备上下文">
          <div className={s.deviceLeft}>
            {onDevice ? (
              <button
                type="button"
                className={s.deviceBackBtn}
                onClick={() => onDevice(activeClientIp)}
                title="返回该设备的访问分析"
              >
                <ArrowLeft size={13} />
                <MonitorSmartphone size={13} />
                {activeClientIp}
              </button>
            ) : (
              <span className={s.deviceIpTag}>
                <MonitorSmartphone size={13} />
                {activeClientIp}
              </span>
            )}
            <span className={s.deviceDesc}>
              设备深链（只读）· 下方为全网同域名追踪，此处单独核对该来源 IP 的活跃连接
            </span>
          </div>

          <div className={s.deviceRight}>
            {result ? (
              deviceMatches.length > 0 ? (
                deviceMatches.map(({ pathLabel, count }) => (
                  <span key={pathLabel} className={s.deviceMatch}>
                    {pathLabel}{count > 1 ? ` ×${count}` : ''}
                  </span>
                ))
              ) : (
                <span className={s.deviceMatchEmpty}>当前未捕获该设备的同域活跃连接</span>
              )
            ) : (
              <span className={s.deviceMatchEmpty}>
                {busyMode === 'inspect' ? '正在核对该设备连接…' : '输入域名或选择站点开始只读追踪'}
              </span>
            )}
            <button
              type="button"
              className={s.deviceClearBtn}
              onClick={clearDeviceContext}
              aria-label="清除设备筛选"
            >
              清除筛选
            </button>
          </div>
        </div>
      )}

      {/* 写操作进行中 / 错误 / 成功回读提示 */}
      {isWriting && (
        <div className={s.busyBanner} role="status">
          <span>正在向 OpenWrt 写入分流规则并自动回读最新状态，请勿关闭页面…</span>
        </div>
      )}
      {error && (
        <div className={s.alertBanner} role="alert">
          <span>{error}</span>
          {input.trim() && !isBusy && (
            <button
              type="button"
              className={s.alertActionBtn}
              onClick={() => void run('inspect', '', result?.domain || input)}
            >
              重新查询核对
            </button>
          )}
        </div>
      )}
      {notice && (
        <div className={s.noticeBanner} data-tone={notice.tone} role="status">
          <span>{notice.text}</span>
        </div>
      )}

      {/* 修改前后路由器回读对比 */}
      {result && before && (
        <section
          className={s.compareCard}
          data-tone={compareOutcome?.tone ?? 'ok'}
          aria-label="修改前后回读对比"
        >
          <header className={s.compareHead}>
            <h2>
              {compareOutcome?.tone === 'warn' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
              规则变更回读对比
            </h2>
            <span className={s.compareBadge} data-tone={compareOutcome?.tone ?? 'ok'}>
              {compareOutcome?.badge ?? 'OpenWrt 已回读确认'}
            </span>
          </header>
          <div className={s.compareGrid}>
            <div className={s.comparePane}>
              <div className={s.comparePaneTitle}>修改前</div>
              <CompareSummary trace={before} />
            </div>
            <div className={`${s.comparePane} ${s.comparePaneAfter}`} data-tone={compareOutcome?.tone ?? 'ok'}>
              <div className={s.comparePaneTitle}>修改后 · 最新回读</div>
              <CompareSummary trace={result} counterpart={before} />
            </div>
          </div>
        </section>
      )}

      {/* 拓扑视图、三联解读与规则编排工作台 */}
      <Topology
        key={runId}
        progress={progress}
        result={result}
        paths={paths}
        active={active && !change}
        retry={() => void run('inspect', '', result?.domain || input)}
        busy={busyMode === 'inspect'}
        writing={isWriting}
        onEdit={(stage, policy = '') => setChange({ stage, policy })}
        onPanel={onPanel}
        onDevice={onDevice}
      />

      {/* OpenWrt 底层查询明细与规则推断 */}
      {result && (
        <details className={s.detailsCard}>
          <summary>
            <span>查看 OpenWrt 查询明细与规则推断</span>
            <ChevronDown size={15} />
          </summary>
          <div className={s.detailsBody}>
            <dl className={s.detailsList}>
              <dt>入口查询日志</dt>
              <dd>
                {result.dnsTopology?.adguard?.cached
                  ? 'AdGuard Home 缓存命中'
                  : result.dnsTopology?.adguard?.forwardedToNg
                    ? '已实测转发至 ChinaDNS-NG'
                    : result.dnsTopology?.adguard?.observed
                      ? '已收到入口查询，未确认转发至 NG'
                      : '未确认转发或无匹配日志'}
              </dd>

              <dt>入口解析地址</dt>
              <dd className={s.monoText}>{result.addresses.join(' · ') || '未返回地址'}</dd>

              {result.cnames.length > 0 && (
                <>
                  <dt>入口 CNAME</dt>
                  <dd className={s.monoText}>{result.cnames.join(' → ')}</dd>
                </>
              )}

              <dt>ADG 过滤检查</dt>
              <dd>{result.adguard || '未知'}</dd>

              <dt>ChinaDNS-NG 直查</dt>
              <dd className={s.monoText}>
                {ngAnswer
                  ? [
                      ngAnswer.addresses.length ? `IPv4: ${ngAnswer.addresses.join(' · ')}` : '',
                      ngAnswer.ipv6Addresses?.length ? `IPv6: ${ngAnswer.ipv6Addresses.join(' · ')}` : '',
                      ngAnswer.cnames.length ? `CNAME: ${ngAnswer.cnames.join(' → ')}` : '',
                    ].filter(Boolean).join('\n') || '未返回记录'
                  : '未取得应答（独立直查运行中的 ChinaDNS-NG，可能命中自身缓存）'}
              </dd>

              <dt>ChinaDNS 配置</dt>
              <dd>{result.dnsRule || '未知'}</dd>

              <dt>防火墙推断</dt>
              <dd className={s.monoText}>{result.routes.join('\n') || '未返回路由信息'}</dd>

              {result.direct && (
                <>
                  <dt>宽带直连依据</dt>
                  <dd>
                    {result.direct.address}:443 的 TLS 握手成功（{result.direct.tlsMs} ms），
                    {result.direct.viaTun
                      ? '本机 TUN 外层连接随本次握手建立与关闭，OpenWrt 匹配到这条未标记连接'
                      : 'OpenWrt 匹配到同一条未标记连接'}
                    ，默认路由为 {result.direct.wan}。未做物理出口抓包。
                  </dd>
                </>
              )}

              <dt>Mihomo 代理</dt>
              <dd className={s.monoText}>
                {result.proxyProbe ? '主动实测 · ' : ''}{result.policy || '未知'}
              </dd>
            </dl>

            {(result.probe?.reason || result.notes.length > 0) && (
              <div className={s.notesList}>
                {result.probe?.reason && <p>{result.probe.reason}</p>}
                {result.notes.map(note => (
                  <p key={note}>{note.replace(/^LAN DNS /, '入口 DNS ')}</p>
                ))}
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
