'use client';

import { useEffect, useRef, useState } from 'react';

// 部分 iPadOS 版本只提供带 WebKit 前缀的原生全屏。
type WebKitPanel = HTMLElement & { webkitRequestFullscreen?: () => void | Promise<void> };
type WebKitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void | Promise<void>;
};

function isNativeFull(element: HTMLElement) {
  return (document.fullscreenElement ?? (document as WebKitDocument).webkitFullscreenElement) === element;
}

async function exitNativeFull() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await (document as WebKitDocument).webkitExitFullscreen?.();
}

/** 嵌入式浏览器可能禁用原生全屏，用顶层浮层铺满当前窗口并保留原有组件状态。 */
export function useBoardFullscreen(active = true) {
  const panel = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  const [screenError, setScreenError] = useState('');
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const changed = () => setFull(isNativeFull(element) || element.popover === 'manual');
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || element.popover !== 'manual' || document.querySelector('dialog[open]')) return;
      element.popover = null;
      setFull(false);
    };
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('webkitfullscreenchange', changed);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('webkitfullscreenchange', changed);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  // 全屏/顶层浮层期间保持屏幕常亮；切到后台会被系统自动释放，回到前台时重新申请。
  useEffect(() => {
    if (!full) return;
    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;
    const acquire = async () => {
      if (disposed || !navigator.wakeLock || document.visibilityState !== 'visible') return;
      if (sentinel && !sentinel.released) return;
      try {
        const next = await navigator.wakeLock.request('screen');
        if (disposed) {
          void next.release();
          return;
        }
        sentinel = next;
        next.addEventListener('release', () => {
          if (sentinel === next) sentinel = null;
        });
      } catch {
        // 浏览器不支持或页面不可见时忽略，不影响全屏展示
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    void acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      const current = sentinel;
      sentinel = null;
      if (current && !current.released) void current.release();
    };
  }, [full]);

  useEffect(() => {
    if (active) return;
    const element = panel.current;
    if (element && isNativeFull(element)) void exitNativeFull().catch(() => setScreenError('请按 Esc 退出全屏'));
    if (element?.popover === 'manual') {
      element.popover = null;
      const timer = window.setTimeout(() => setFull(false), 0);
      return () => window.clearTimeout(timer);
    }
  }, [active]);

  function exit() {
    const element = panel.current;
    if (!element) return;
    if (isNativeFull(element)) void exitNativeFull().catch(() => setScreenError('请按 Esc 退出全屏'));
    if (element.popover === 'manual') {
      element.popover = null;
      setFull(false);
    }
  }

  async function toggleFull() {
    const element = panel.current;
    if (!element) return;
    setScreenError('');
    if (full) return exit();
    // 主屏幕应用已拥有独立窗口，避免 iPad 再进入带浏览器工具栏的原生全屏。
    const isStandalone = (navigator as Navigator & { standalone?: boolean }).standalone ||
      window.matchMedia('(display-mode: standalone) and (any-pointer: coarse)').matches;
    if (!isStandalone || !element.showPopover) {
      const target: WebKitPanel = element;
      try {
        if (typeof target.requestFullscreen === 'function') {
          await target.requestFullscreen({ navigationUI: 'hide' });
          return;
        }
        if (target.webkitRequestFullscreen) {
          await target.webkitRequestFullscreen();
          return;
        }
      } catch {
        // 原生请求被拒绝时继续使用当前窗口。
      }
    }
    if (!element.isConnected || !element.clientWidth) return;
    try {
      element.popover = 'manual';
      element.showPopover();
      setFull(true);
    } catch {
      element.popover = null;
      setScreenError('浏览器无法切换全屏');
    }
  }
  return { panel, full, screenError, exit, toggleFull };
}
