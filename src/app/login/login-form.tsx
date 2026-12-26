'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

import HomeOpsLogo from '@/app/components/HomeOpsLogo';
import ThemeToggle from '@/app/components/ThemeToggle';
import shellStyles from '@/app/components/homeops-shell.module.css';
import styles from './login.module.css';

export default function LoginForm({ destination = '/homepage', pocketIdEnabled, pocketIdFailed }: {
  destination?: string; pocketIdEnabled: boolean; pocketIdFailed: boolean;
}) {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(pocketIdFailed ? 'Pocket ID 登录失败，请重试或使用密码登录。' : '');
  const [submitting, setSubmitting] = useState(false);

  // 已登录则直接进入统一服务首页
  useEffect(() => {
    fetch('/api/auth/get-session')
      .then((response) => response.json())
      .then((data) => {
        if (data?.session && data?.user) {
          router.replace(destination);
        }
      })
      .catch(() => {});
  }, [router, destination]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch('/api/auth/sign-in/username', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, rememberMe: true }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 429) {
          const retryAfter = Number(
            response.headers.get('X-Retry-After') ?? response.headers.get('Retry-After'),
          );
          setError(
            Number.isFinite(retryAfter) && retryAfter > 0
              ? `登录尝试过于频繁，请 ${Math.ceil(retryAfter)} 秒后重试`
              : '登录尝试过于频繁，请稍后重试',
          );
          return;
        }
        if (response.status >= 500) {
          setError(data?.message ? `服务端错误：${data.message}` : '服务端登录异常，请稍后重试或查看服务日志');
          return;
        }
        setError(data?.message ?? '登录失败');
        return;
      }
      router.push(destination);
      router.refresh();
    } catch {
      setError('网络错误，请重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className={`${shellStyles.shell} ${styles.wrap}`}>
      <div className={styles.themeCorner}>
        <ThemeToggle variant="segmented" />
      </div>
      <div className={styles.panel}>
        <HomeOpsLogo size={38} />
        <div className={styles.rule} />

        <div>
          <span className={styles.eyebrow}>ACCESS / CONTROL PLANE</span>
          <h1 className={styles.title}>登录</h1>
          <p className={styles.subtitle}>使用管理员用户名与密码访问控制台。</p>
        </div>

        <form onSubmit={handleSubmit} className={styles.form}>
          <div className={styles.field}>
            <label htmlFor="username" className={styles.label}>
              用户名
            </label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              required
              placeholder="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className={styles.input}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="password" className={styles.label}>
              密码
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              placeholder="••••••••"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={styles.input}
            />
          </div>

          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}

          <button type="submit" disabled={submitting} className={styles.button}>
            {submitting ? '认证中…' : '登 录'}
          </button>
        </form>

        {pocketIdEnabled && (
          <form action="/api/auth/pocket-id/start" method="post" className={styles.form}>
            <button type="submit" className={styles.button}>使用 Pocket ID 登录</button>
          </form>
        )}

        <div className={styles.status}>
          <i />
          <span>LOCAL NODE · OWNER AUTHENTICATION</span>
        </div>
      </div>
    </main>
  );
}
