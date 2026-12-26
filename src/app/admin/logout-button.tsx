'use client';

import { useEffect, useRef, useState } from 'react';
import { LogOut } from 'lucide-react';
import { useRouter } from 'next/navigation';

interface LogoutButtonProps {
  className?: string;
}

export default function LogoutButton({ className }: LogoutButtonProps) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleLogout() {
    if (submitting) return;
    setSubmitting(true);
    setFailed(false);
    try {
      // better-auth 的登出端点要求合法 JSON body，否则返回 400、cookie 不会被清除，
      // 最终表现为「跳到登录页但刷新后仍处于登录态」。
      const res = await fetch('/api/auth/sign-out', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) {
        setFailed(true);
        timerRef.current = window.setTimeout(() => setFailed(false), 2000);
        return;
      }
      router.push('/login');
      router.refresh();
    } catch {
      setFailed(true);
      timerRef.current = window.setTimeout(() => setFailed(false), 2000);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleLogout}
      disabled={submitting}
      className={className ?? 'inline-flex items-center gap-2 bg-gray-700 hover:bg-gray-800 disabled:opacity-60 text-white font-medium py-2 px-4 rounded-md transition-colors'}
    >
      <LogOut size={14} aria-hidden="true" />
      {failed ? '退出失败' : '退出登录'}
    </button>
  );
}
