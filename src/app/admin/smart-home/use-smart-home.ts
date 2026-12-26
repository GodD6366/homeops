'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { SmartHomeSnapshot } from '@/app/types/smart-home.type';

/** 概览与户型共用同一份只读状态源，页面回到前台时立即同步。 */
export function useSmartHome(interval = 60000) {
  const [data, setData] = useState<SmartHomeSnapshot>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setLoading(true);
    try {
      const res = await fetch('/api/smart-home', { cache: 'no-store' });
      if ([401, 403].includes(res.status) || res.redirected) setData(undefined);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.data?.message || '读取失败');
      setData(json.data);
      setError('');
    } catch (err) {
      setError(
        err instanceof Error && !/JSON|fetch/i.test(err.message)
          ? err.message
          : '刷新失败，请检查网络或登录状态。',
      );
    } finally {
      setLoading(false);
      pending.current = false;
    }
  }, []);
  useEffect(() => {
    const check = () => {
      if (!document.hidden) void refresh();
    };
    check();
    const timer = setInterval(check, interval);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, interval]);
  return { data, error, loading, refresh };
}
