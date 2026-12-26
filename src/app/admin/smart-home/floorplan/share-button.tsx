'use client';

import { Check, Copy, Eye, Link2, Share2, X } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import styles from '@/app/admin/smart-home/floorplan/share.module.css';

interface LinkData {
  token: string;
  expiresAt: number;
  live: boolean;
}

interface ShareDialogProps {
  close: () => void;
}

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
async function manage(method: Method, options?: { days: number; live: boolean } | { token: string; live: boolean },
  signal?: AbortSignal): Promise<LinkData | null> {
  const response = await fetch('/api/smart-home/share', {
    method, cache: 'no-store', signal,
    headers: { 'X-Homeops-View': 'floorplan', 'Content-Type': 'application/json' },
    body: method === 'POST' || method === 'PUT' ? JSON.stringify(options) : undefined,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.data?.message || '暂时无法管理分享');
  return result.data;
}

function ShareDialog({ close }: ShareDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [days, setDays] = useState(7);
  const [live, setLive] = useState(true);
  const [link, setLink] = useState<LinkData | null>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const href = link ? new URL('/share/floorplan#' + link.token, window.location.origin).href : '';

  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const controller = new AbortController();
    manage('GET', undefined, controller.signal).then(setLink).catch(error => {
      if (!controller.signal.aborted) setError(error.message || '分享状态读取失败');
    });
    return () => {
      controller.abort();
      modal.close();
    };
  }, []);

  useEffect(() => {
    if (!link) return;
    const timer = window.setInterval(() => {
      if (link.expiresAt <= Date.now()) setLink(null);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [link]);

  async function change(method: Method) {
    setBusy(true);
    setCopied(false);
    setError('');
    try {
      setLink(await manage(method, method === 'PUT' && link ? { token: link.token, live: !link.live } : { days, live }));
    } catch (error) {
      setError(error instanceof Error ? error.message : '请求失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    setError('');
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
    } catch {
      // 局域网 HTTP 可能没有 Clipboard API，保留选中内容供手动复制。
      const input = field.current;
      if (!input) return;
      input.focus();
      input.select();
      input.setSelectionRange(0, href.length);
      try {
        if (document.execCommand('copy')) {
          setCopied(true);
          return;
        }
      } catch { /* 浏览器禁用复制 */ }
      setError('已选中链接，请手动复制');
    }
  }

  async function send() {
    try {
      await navigator.share({ title: '3D 户型图', url: href });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setError('系统分享不可用，请复制链接');
    }
  }

  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="floorplan-share-title"
      onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
      <header>
        <h2 id="floorplan-share-title">分享 3D 户型图</h2>
        <button aria-label="关闭分享" disabled={busy} onClick={close}><X size={19}/></button>
      </header>
      <p className={styles.scope}><Eye size={16}/>免登录 · 全部图层只读，含施工照片、布线、设备名称和网络接入信息</p>
      {link !== undefined && <button className={styles.live} role="switch" aria-label="实时效果"
        aria-checked={link?.live ?? live} disabled={busy} onClick={() => link ? void change('PUT') : setLive(!live)}>
        <span>实时效果<small>同步家电状态与动效</small></span>
        <i aria-hidden="true"/>
      </button>}
      {link === undefined ? (error ?
        <button className={styles.primary} disabled={busy} onClick={() => void change('GET')}>重试</button> :
        <p role="status">正在读取分享状态…</p>
      ) : link ? <>
        <div className={styles.info}>
          <span>{new Date(link.expiresAt).toLocaleString('zh-CN', { month: 'long', day: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: false })} 到期</span>
          <button className={styles.stop} disabled={busy} onClick={() => void change('DELETE')}>停止分享</button>
        </div>
        <input aria-label="只读分享链接" ref={field} value={href} readOnly onFocus={event => event.target.select()}/>
        <div className={styles.actions}>
          <button className={styles.primary} disabled={busy} onClick={() => void copy()} aria-live="polite">
            {copied ? <><Check size={17}/>已复制</> : <><Copy size={16}/>复制链接</>}
          </button>
          {typeof navigator.share === 'function' &&
            <button disabled={busy} onClick={() => void send()}><Share2 size={16}/>分享</button>}
        </div>
      </> : <>
        <fieldset disabled={busy}>
          <legend>链接有效期</legend>
          <div>{[1, 7, 30].map(value => (
            <button key={value} aria-pressed={days === value} onClick={() => setDays(value)}>
              {value === 1 ? '24 小时' : value + ' 天'}
            </button>
          ))}</div>
        </fieldset>
        <button className={styles.primary} disabled={busy} onClick={() => void change('POST')}>
          <Link2 size={18}/>创建链接
        </button>
      </>}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}

export function ShareButton({ onOpen }: { onOpen: () => void }) {
  const expanded = useSearchParams().get('share') === '1';
  function show(open: boolean) {
    const url = new URL(window.location.href);
    if (open) {
      onOpen();
      url.searchParams.set('share', '1');
    } else url.searchParams.delete('share');
    window.history.replaceState(null, '', url);
  }
  return <>
    <button aria-label="分享户型图" title="分享户型图" aria-haspopup="dialog" aria-expanded={expanded}
      onClick={() => show(true)}><Share2/></button>
    {expanded && <ShareDialog close={() => show(false)}/>}
  </>;
}
