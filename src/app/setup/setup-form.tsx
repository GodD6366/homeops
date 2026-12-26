'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import HomeOpsLogo from '@/app/components/HomeOpsLogo';
import ThemeToggle from '@/app/components/ThemeToggle';
import shellStyles from '@/app/components/homeops-shell.module.css';
import authStyles from '@/app/login/login.module.css';

async function signIn(username: string, password: string): Promise<{ ok: boolean; message: string }> {
  try {
    const response = await fetch('/api/auth/sign-in/username', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { ok: false, message: data?.message ?? '登录失败' };
    }
    return { ok: true, message: '' };
  } catch {
    return { ok: false, message: '网络错误，请重试' };
  }
}

export default function SetupForm() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError('');

    try {
      const response = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data?.data?.message ?? '初始化失败');
        return;
      }

      // 创建 OWNER 成功后直接登录并进入统一服务首页
      const result = await signIn(username, password);
      if (!result.ok) {
        setError(`OWNER 已创建，但登录失败：${result.message}`);
        return;
      }
      router.push('/homepage');
      router.refresh();
    } catch {
      setError('网络错误，请重试');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className={`${shellStyles.shell} ${authStyles.wrap}`}>
      <div className={authStyles.themeCorner}>
        <ThemeToggle variant="segmented" />
      </div>
      <section className={authStyles.panel} aria-labelledby="setup-title">
        <HomeOpsLogo size={38} />
        <div>
          <span className={authStyles.eyebrow}>SYSTEM INITIALIZATION</span>
          <h1 id="setup-title" className={authStyles.title}>初始化实例</h1>
          <p className={authStyles.subtitle}>
            创建首个管理员（OWNER）。第一个注册的账户即管理员，创建后注册入口将永久关闭。
          </p>
        </div>

        <form onSubmit={handleSubmit} className={authStyles.form}>
          <div className={authStyles.field}>
            <label htmlFor="username" className={authStyles.label}>
              用户名
            </label>
            <input
              id="username"
              type="text"
              autoComplete="username"
              required
              minLength={3}
              maxLength={30}
              pattern="[a-zA-Z0-9_]+"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className={authStyles.input}
              placeholder="字母、数字、下划线"
            />
          </div>

          <div className={authStyles.field}>
            <label htmlFor="password" className={authStyles.label}>
              密码
            </label>
            <input
              id="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={authStyles.input}
              placeholder="至少 8 位"
            />
          </div>

          {error && (
            <p className={authStyles.error} role="alert">
              {error}
            </p>
          )}

          <button type="submit" disabled={submitting} className={authStyles.button}>
            {submitting ? '创建中…' : '创建 OWNER 并进入后台'}
          </button>
        </form>

        <div className={authStyles.status}>
          <i />
          <span>LOCAL NODE · FIRST-RUN SETUP</span>
        </div>
      </section>
    </main>
  );
}
