'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';

import type { ReactNode } from 'react';

/** 主题模式：system=跟随系统（默认），light=浅色，dark=深色 */
export type ThemeMode = 'system' | 'light' | 'dark';
/** 实际渲染的主题（system 会按系统 prefers-color-scheme 解析） */
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'app-theme';
const MEDIA_QUERY = '(prefers-color-scheme: light)';
/** 同标签页内的主题变更事件（localStorage 的 storage 事件只在其他标签页触发） */
const CHANGE_EVENT = 'app-theme-change';

const THEME_COLOR: Record<ResolvedTheme, string> = {
  light: '#ffffff',
  dark: '#0d0e11',
};

interface ThemeContextValue {
  /** 用户选择的模式（system | light | dark） */
  mode: ThemeMode;
  /** 实际生效的主题（light | dark） */
  resolved: ResolvedTheme;
  /** 当前操作系统的实时配色偏好（用于在 UI 中提示「跟随系统（当前浅色/深色）」） */
  systemTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  /** 快速循环切换主题 */
  cycle: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStoredMode(): ThemeMode {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === 'light' || raw === 'dark' ? raw : 'system';
  } catch {
    return 'system';
  }
}

function readSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia(MEDIA_QUERY).matches ? 'light' : 'dark';
}

function subscribeMode(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

function subscribeSystem(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const media = window.matchMedia(MEDIA_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function getServerMode(): ThemeMode {
  return 'system';
}

function getServerTheme(): ResolvedTheme {
  return 'dark';
}

function updateMeta(name: string, content: string) {
  const nodes = document.querySelectorAll(`meta[name="${name}"]`);
  if (!nodes.length) {
    const meta = document.createElement('meta');
    meta.name = name;
    meta.content = content;
    document.head.appendChild(meta);
    return;
  }
  nodes.forEach((node) => {
    node.setAttribute('content', content);
  });
}

function applyTheme(mode: ThemeMode, resolved: ResolvedTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.dataset.themeMode = mode;
  updateMeta('color-scheme', mode === 'system' ? 'light dark' : mode);
  updateMeta('theme-color', THEME_COLOR[resolved]);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  // 首屏（含水合）使用服务端快照渲染，随后同步到客户端真实模式与系统偏好，避免水合不一致；
  // 首帧视觉由 layout.tsx 的阻塞防闪烁脚本保证零闪烁。
  const mode = useSyncExternalStore(subscribeMode, readStoredMode, getServerMode);
  const systemTheme = useSyncExternalStore(subscribeSystem, readSystemTheme, getServerTheme);
  const resolved: ResolvedTheme = mode === 'system' ? systemTheme : mode;

  useEffect(() => {
    applyTheme(mode, resolved);
  }, [mode, resolved]);

  const setMode = useCallback((next: ThemeMode) => {
    try {
      if (next === 'system') {
        // 切回跟随系统时清除手动覆写键，确保未来系统明暗切换持续自动生效。
        window.localStorage.removeItem(STORAGE_KEY);
      } else {
        window.localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // 隐私模式或存储受限时仍立刻应用到当前页面
      applyTheme(next, next === 'system' ? readSystemTheme() : next);
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);

  const cycle = useCallback(() => {
    if (mode === 'system') {
      // 跟随系统时点击立刻切到当前显示色的反色，确保首次点击即见视觉变化。
      setMode(resolved === 'dark' ? 'light' : 'dark');
    } else if (mode === 'light') {
      setMode('dark');
    } else {
      setMode('system');
    }
  }, [mode, resolved, setMode]);

  const value = useMemo<ThemeContextValue>(
    () => ({ mode, resolved, systemTheme, setMode, cycle }),
    [mode, resolved, systemTheme, setMode, cycle],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme 必须在 ThemeProvider 内使用');
  return ctx;
}
