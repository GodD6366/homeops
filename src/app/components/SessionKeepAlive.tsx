'use client';

import { useEffect } from 'react';

const KEEPALIVE_STORAGE_KEY = 'homeops-session-keepalive-at:v2';
const KEEPALIVE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * 浏览器端登录态静默保活：
 * 大多数页面通过 Server Component 读取会话，RSC 无法下发 `Set-Cookie` 更新浏览器 Cookie Max-Age。
 * 通过在客户端定期调用一次 `/api/auth/get-session`，触发 Better Auth 滑动续期并刷新持久化 Cookie，
 * 避免长期只访问看板而不进登录页时被浏览器 400 天 Cookie 上限或旧有效期清除。
 */
export default function SessionKeepAlive() {
  useEffect(() => {
    const pathname = window.location.pathname;
    if (pathname === '/login' || pathname === '/setup' || pathname === '/share/floorplan') return;

    const refreshIfDue = () => {
      try {
        const lastAt = Number(window.localStorage.getItem(KEEPALIVE_STORAGE_KEY) || '0');
        if (Number.isFinite(lastAt) && Date.now() - lastAt < KEEPALIVE_INTERVAL_MS) {
          return;
        }
      } catch {
        // localStorage 不可用时继续尝试静默刷新
      }

      void fetch('/api/auth/get-session', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      })
        .then((response) => {
          if (!response.ok) return;
          try {
            window.localStorage.setItem(KEEPALIVE_STORAGE_KEY, String(Date.now()));
          } catch {
            // 忽略存储异常
          }
        })
        .catch(() => undefined);
    };

    refreshIfDue();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refreshIfDue();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  return null;
}
