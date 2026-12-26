'use client';

import { ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { ConsoleLoading } from '@/app/components/ConsoleLoading';
import styles from '@/app/netdash/chinadns-panel.module.css';
import panelStyles from '@/app/netdash/netdash.module.css';

import type { FormEvent } from 'react';
import type { ChinaDnsStatus } from '@/app/server/netdash-chinadns.server';

export const CHINADNS_SYNC_EVENT = 'homeops:chinadns-updated';

interface Draft {
  chinaDns: string;
  trustDns: string;
  timeoutSec: string;
  cache: string;
  cacheStale: string;
}

interface PendingConfirm {
  title: string;
  description: string;
  confirmLabel: string;
  payload: Record<string, unknown>;
  kind: 'configure' | 'restart' | 'rollback';
  previous?: ChinaDnsStatus;
}

const UPSTREAM = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:#(\d{1,5}))?$/;

function isValidUpstream(value: string): boolean {
  const match = UPSTREAM.exec(value);
  if (!match) return false;
  for (const octet of match.slice(1, 5)) {
    if (Number(octet) > 255) return false;
  }
  if (match[5] !== undefined) {
    const port = Number(match[5]);
    if (port < 1 || port > 65535) return false;
  }
  return true;
}

function splitUpstreams(value: string): string[] {
  return value.split(/[\s,，]+/).map((item) => item.trim()).filter(Boolean);
}

function integerInRange(value: string, min: number, max: number): boolean {
  return /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;
}

function draftFrom(status: ChinaDnsStatus): Draft {
  return {
    chinaDns: status.chinaDns.join('\n'),
    trustDns: status.trustDns.join('\n'),
    timeoutSec: String(status.timeoutSec),
    cache: String(status.cache),
    cacheStale: String(status.cacheStale),
  };
}

function shortVersion(version: string): string {
  return version.replace(/^ChinaDNS-NG\s+/, '').split('|')[0].trim() || version;
}

function broadcastChinaDnsStatus(status: ChinaDnsStatus): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ChinaDnsStatus>(CHINADNS_SYNC_EVENT, { detail: status }));
}

export interface ChinaDnsSample {
  status: ChinaDnsStatus | null;
  sampledAt: number | null;
  error: string;
}

/** 管理面板、设置区和大盘共用同步读取。写入成功后丢弃在途旧快照并向同页设置区广播最新状态。 */
export function useChinaDnsStatus(enabled: boolean, live: boolean, revision: number) {
  const [sample, setSample] = useState<ChinaDnsSample>({ status: null, sampledAt: null, error: '' });
  const [loading, setLoading] = useState(true);
  const request = useRef<AbortController | null>(null);

  const applyStatus = useCallback((status: ChinaDnsStatus) => {
    request.current?.abort();
    request.current = null;
    setLoading(false);
    setSample({ status, sampledAt: Date.now(), error: '' });
  }, []);

  const update = useCallback((status: ChinaDnsStatus) => {
    applyStatus(status);
    broadcastChinaDnsStatus(status);
  }, [applyStatus]);

  const load = useCallback(async (showSpinner = false) => {
    if (request.current && !showSpinner) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (showSpinner) setLoading(true);
    try {
      const response = await fetch('/api/netdash/chinadns', { cache: 'no-store', signal: controller.signal });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.status) throw new Error(body?.error || '无法获取 ChinaDNS-NG 状态');
      if (!controller.signal.aborted) applyStatus(body.status);
    } catch (reason) {
      if (controller.signal.aborted) return;
      const error = reason instanceof Error ? reason.message : '无法获取 ChinaDNS-NG 状态';
      setSample((previous) => ({ ...previous, error }));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  }, [applyStatus]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => void load(true), 0);
    const poll = () => { if (!document.hidden) void load(); };
    const interval = live ? window.setInterval(poll, 15_000) : undefined;
    const onExternalUpdate = (event: Event) => {
      const detail = (event as CustomEvent<ChinaDnsStatus>).detail;
      if (detail && typeof detail === 'object') applyStatus(detail);
    };
    if (live) document.addEventListener('visibilitychange', poll);
    window.addEventListener(CHINADNS_SYNC_EVENT, onExternalUpdate);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener(CHINADNS_SYNC_EVENT, onExternalUpdate);
      request.current?.abort();
      request.current = null;
    };
  }, [enabled, live, load, revision, applyStatus]);

  return { sample, loading, load, update };
}

interface ChinadnsPanelProps {
  canEdit: boolean;
  monitor: ReturnType<typeof useChinaDnsStatus>;
  onTrace?: () => void;
}

export function ChinadnsPanel({ canEdit, monitor, onTrace }: ChinadnsPanelProps) {
  const { sample, loading, load, update } = monitor;
  const { status } = sample;
  const [actionError, setError] = useState('');
  const error = actionError || sample.error;
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [formError, setFormError] = useState('');
  const [previousConfig, setPreviousConfig] = useState<ChinaDnsStatus | null>(null);
  const [confirmState, setConfirmState] = useState<PendingConfirm | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmTitleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (confirmState && !dialog.open) {
      dialog.showModal();
    } else if (!confirmState && dialog.open) {
      dialog.close();
    }
  }, [confirmState]);

  const runAction = useCallback(async (
    payload: Record<string, unknown>,
    kind: 'configure' | 'restart' | 'rollback',
    snapshotBefore?: ChinaDnsStatus,
  ) => {
    if (pending) return;
    setPending(kind);
    setError('');
    setMessage('');
    setFormError('');
    try {
      const response = await fetch('/api/netdash/chinadns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body?.status) throw new Error(body?.error || '操作失败');
      update(body.status);
      if (kind === 'configure') {
        if (snapshotBefore) setPreviousConfig(snapshotBefore);
        setEditing(false);
        setDraft(null);
        setMessage('配置已保存，ChinaDNS-NG 已重启');
      } else if (kind === 'rollback') {
        setPreviousConfig(null);
        setEditing(false);
        setDraft(null);
        setMessage('已恢复修改前的 ChinaDNS-NG 配置并重启');
      } else {
        setMessage('ChinaDNS-NG 已重启');
      }
    } catch (reason) {
      const text = reason instanceof Error ? reason.message : '操作失败';
      if (kind === 'configure') setFormError(text);
      else setError(text);
    } finally {
      setPending(null);
    }
  }, [pending, update]);

  const beginEdit = () => {
    if (!status || pending) return;
    setDraft(draftFrom(status));
    setEditing(true);
    setMessage('');
    setError('');
    setFormError('');
  };

  const saveDraft = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft || !status || pending) return;
    const chinaDns = splitUpstreams(draft.chinaDns);
    const trustDns = splitUpstreams(draft.trustDns);
    if (!chinaDns.length || chinaDns.length > 4 || !chinaDns.every(isValidUpstream)) {
      setFormError('国内 DNS 请填写 1–4 个 IPv4 或 IPv4#端口');
      return;
    }
    if (!trustDns.length || trustDns.length > 4 || !trustDns.every(isValidUpstream)) {
      setFormError('代理域名上游请填写 1–4 个 IPv4 或 IPv4#端口');
      return;
    }
    if (!integerInRange(draft.timeoutSec, 1, 10)) {
      setFormError('超时时间请输入 1–10 之间的整数秒');
      return;
    }
    if (!integerInRange(draft.cache, 0, 65536)) {
      setFormError('缓存条数请输入 0–65536 之间的整数');
      return;
    }
    if (!integerInRange(draft.cacheStale, 0, 604800)) {
      setFormError('缓存过期时间请输入 0–604800 之间的整数秒');
      return;
    }
    setFormError('');
    setConfirmState({
      title: '保存配置并重启 ChinaDNS-NG？',
      description: '写入后将重启路由器上的 ChinaDNS-NG 服务（重启期间 DNS 解析可能短暂中断 1–2 秒）。若服务启动异常，路由器会自动回滚旧配置。',
      confirmLabel: '确认保存并重启',
      kind: 'configure',
      previous: status,
      payload: {
        action: 'configure',
        chinaDns,
        trustDns,
        timeoutSec: Number(draft.timeoutSec),
        cache: Number(draft.cache),
        cacheStale: Number(draft.cacheStale),
      },
    });
  };

  const running = !sample.error && Boolean(status?.running);

  return (
    <section>
      <dialog
        ref={dialogRef}
        className={styles.confirmDialog}
        aria-labelledby={confirmTitleId}
        onCancel={(event) => {
          event.preventDefault();
          if (pending === null) setConfirmState(null);
        }}
      >
        {confirmState && (
          <div className={styles.confirmInner}>
            <h3 id={confirmTitleId}>{confirmState.title}</h3>
            <p>{confirmState.description}</p>
            <div className={styles.confirmActions}>
              <button type="button" autoFocus onClick={() => setConfirmState(null)}>
                取消
              </button>
              <button
                type="button"
                className={panelStyles.primaryAction}
                onClick={() => {
                  const target = confirmState;
                  setConfirmState(null);
                  void runAction(target.payload, target.kind, target.previous);
                }}
              >
                {confirmState.confirmLabel}
              </button>
            </div>
          </div>
        )}
      </dialog>

      {error && <div className={panelStyles.errorLine} role="alert">ERR: {error}</div>}
      {!status && !error && <ConsoleLoading label="正在读取 ChinaDNS-NG 状态" variant="inline" />}

      {status && (
        <>
          <div className={`${panelStyles.actionStrip} ${running ? '' : panelStyles.actionStripPaused}`}>
            <div className={panelStyles.actionStripState}>
              <ShieldCheck size={17} aria-hidden="true" />
              <span>
                <strong>{sample.error ? '状态读取失败，显示上次配置' : running ? 'DNS 分流服务运行中' : 'DNS 分流服务未运行'}</strong>
                <small>{running ? `PID ${status.pid ?? '--'} · 监听 ${status.listen}` : '普通域名解析可能受影响，可尝试立即重启恢复'}</small>
              </span>
            </div>
            {canEdit ? (
              <div className={panelStyles.actionButtons}>
                <button type="button" disabled={pending !== null || loading} onClick={() => void load(true)}>
                  {loading ? '刷新中…' : '刷新'}
                </button>
                <button type="button" disabled={pending !== null || editing || !!sample.error} onClick={beginEdit}>编辑配置</button>
                <button
                  type="button"
                  disabled={pending !== null}
                  onClick={() => setConfirmState({
                    title: running ? '重启 ChinaDNS-NG 服务？' : '启动并恢复 ChinaDNS-NG 服务？',
                    description: '重启期间局域网 DNS 解析可能短暂中断（通常不到 2 秒），完成后将自动回读进程状态。',
                    confirmLabel: running ? '确认重启' : '确认重启恢复',
                    kind: 'restart',
                    payload: { action: 'restart' },
                  })}
                >
                  {pending === 'restart' ? '重启中…' : running ? '重启服务' : '重启恢复'}
                </button>
              </div>
            ) : (
              <span className={panelStyles.readOnlyHint}>只读</span>
            )}
          </div>

          {!editing && <>
            <div className={panelStyles.subTitle}>
              <span>分流配置 {onTrace && <button type="button" className={panelStyles.traceLink} onClick={onTrace}>验证分流 ›</button>}</span>
              <span>{shortVersion(status.version)}</span>
            </div>

            <dl className={styles.facts}>
              <div className={styles.fact}>
                <dt>默认策略</dt>
                <dd>{status.defaultTag === 'chn' ? '国内 DNS（chn）' : status.defaultTag}</dd>
              </div>
              <div className={styles.fact}>
                <dt>国内 DNS</dt>
                <dd className={styles.mono}>{status.chinaDns.join(' · ') || '--'}</dd>
              </div>
              <div className={styles.fact}>
                <dt>代理域名上游</dt>
                <dd className={styles.mono}>{status.trustDns.join(' · ') || '--'}</dd>
              </div>
              <div className={styles.fact}>
                <dt>GFW 列表文件</dt>
                <dd className={styles.mono}>{status.gfwlistFile} <small>{status.gfwlistCount.toLocaleString('zh-CN')} 条</small></dd>
              </div>
              <div className={styles.fact}>
                <dt>超时</dt>
                <dd>{status.timeoutSec} 秒</dd>
              </div>
              <div className={styles.fact}>
                <dt>缓存容量</dt>
                <dd>{status.cache > 0 ? status.cache.toLocaleString('zh-CN') : '关闭'}</dd>
              </div>
              <div className={styles.fact}>
                <dt>缓存过期</dt>
                <dd>{status.cacheStale} 秒</dd>
              </div>
            </dl>
          </>}

          {message && (
            <div className={styles.noticeRow} role="status">
              <span>{message}</span>
              {canEdit && previousConfig && (
                <button
                  type="button"
                  disabled={pending !== null}
                  onClick={() => setConfirmState({
                    title: '恢复修改前的 ChinaDNS-NG 配置？',
                    description: `将回滚国内 DNS（${previousConfig.chinaDns.join(', ')}）、代理上游（${previousConfig.trustDns.join(', ')}）与缓存参数，并重启服务。`,
                    confirmLabel: '确认恢复',
                    kind: 'rollback',
                    payload: {
                      action: 'configure',
                      chinaDns: previousConfig.chinaDns,
                      trustDns: previousConfig.trustDns,
                      timeoutSec: previousConfig.timeoutSec,
                      cache: previousConfig.cache,
                      cacheStale: previousConfig.cacheStale,
                    },
                  })}
                >
                  {pending === 'rollback' ? '恢复中…' : '恢复修改前配置'}
                </button>
              )}
            </div>
          )}

          {editing && draft && (
            <form className={styles.editor} onSubmit={saveDraft}>
              <div className={styles.editorHead}>
                <strong>编辑分流配置</strong>
                <small>保存后会重启 ChinaDNS-NG，正在进行的 DNS 查询可能重试一次。</small>
              </div>
              <div className={styles.fields}>
                <label className={styles.wide}>
                  国内 DNS（每行或逗号分隔，IPv4 或 IPv4#端口）
                  <textarea
                    rows={2}
                    value={draft.chinaDns}
                    disabled={pending !== null}
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(event) => {
                      setDraft({ ...draft, chinaDns: event.target.value });
                      setFormError('');
                    }}
                  />
                </label>
                <label className={styles.wide}>
                  代理域名上游（Mihomo DNS）
                  <textarea
                    rows={2}
                    value={draft.trustDns}
                    disabled={pending !== null}
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(event) => {
                      setDraft({ ...draft, trustDns: event.target.value });
                      setFormError('');
                    }}
                  />
                </label>
                <label>
                  超时（秒，1–10）
                  <input
                    inputMode="numeric"
                    value={draft.timeoutSec}
                    disabled={pending !== null}
                    onChange={(event) => {
                      setDraft({ ...draft, timeoutSec: event.target.value });
                      setFormError('');
                    }}
                  />
                </label>
                <label>
                  缓存条数（0–65536）
                  <input
                    inputMode="numeric"
                    value={draft.cache}
                    disabled={pending !== null}
                    onChange={(event) => {
                      setDraft({ ...draft, cache: event.target.value });
                      setFormError('');
                    }}
                  />
                </label>
                <label>
                  缓存过期（秒，0–604800）
                  <input
                    inputMode="numeric"
                    value={draft.cacheStale}
                    disabled={pending !== null}
                    onChange={(event) => {
                      setDraft({ ...draft, cacheStale: event.target.value });
                      setFormError('');
                    }}
                  />
                </label>
              </div>
              {formError && <div className={styles.formError} role="alert">{formError}</div>}
              <div className={panelStyles.actionButtons}>
                <button type="button" disabled={pending !== null} onClick={() => {
                  setEditing(false);
                  setDraft(null);
                  setFormError('');
                }}>取消</button>
                <button type="submit" className={panelStyles.primaryAction} disabled={pending !== null}>
                  {pending === 'configure' ? '保存并重启中…' : '保存并重启'}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
