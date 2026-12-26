'use client';

import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { useTheme } from './ThemeProvider';
import styles from './theme-toggle.module.css';

import type { CSSProperties } from 'react';
import type { ResolvedTheme, ThemeMode } from './ThemeProvider';

const MODE_LABEL: Record<ThemeMode, string> = {
  system: '自动',
  light: '浅色',
  dark: '深色',
};

const MODE_FULL_LABEL: Record<ThemeMode, string> = {
  system: '跟随系统',
  light: '浅色主题',
  dark: '深色主题',
};

const RESOLVED_LABEL: Record<ResolvedTheme, string> = {
  light: '浅色',
  dark: '深色',
};

function ModeIcon({ mode, size = 14 }: { mode: ThemeMode; size?: number }) {
  if (mode === 'light') return <Sun size={size} aria-hidden="true" />;
  if (mode === 'dark') return <Moon size={size} aria-hidden="true" />;
  return <Monitor size={size} aria-hidden="true" />;
}

interface ThemeToggleProps {
  /** 紧凑模式：仅显示图标，点击弹出三态选择菜单 */
  compact?: boolean;
  /**
   * menu（默认）：单按钮点击展开「跟随系统 / 浅色 / 深色」菜单，适合顶栏、工具栏与窄屏
   * segmented：三态分段直选条，适合抽屉、登录页、设置页等空间充裕处
   */
  variant?: 'menu' | 'segmented';
  className?: string;
}

const MODES: readonly ThemeMode[] = ['system', 'light', 'dark'];

/**
 * 主题切换控件：支持「跟随系统（自动）/ 浅色 / 深色」三态主动选择。
 * menu 形态使用 body Portal 定位，确保不会被侧边栏 overflow:hidden 裁切。
 */
export default function ThemeToggle({ compact = false, variant = 'menu', className = '' }: ThemeToggleProps) {
  const { mode, resolved, systemTheme, setMode } = useTheme();
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = 176;
    const menuHeight = 132;
    const margin = 8;
    const openUp = window.innerHeight - rect.bottom < menuHeight + margin && rect.top > menuHeight + margin;
    // 默认向右对齐触发器右边缘；若左侧空间不足则贴左边缘。
    let left = rect.right - menuWidth;
    if (left < margin) left = Math.min(rect.left, window.innerWidth - menuWidth - margin);
    left = Math.max(margin, Math.min(left, window.innerWidth - menuWidth - margin));

    setMenuStyle({
      left,
      width: menuWidth,
      ...(openUp
        ? { bottom: window.innerHeight - rect.top + 6 }
        : { top: rect.bottom + 6 }),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (triggerRef.current?.contains(target) || menuRef.current?.contains(target))) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewportChange = () => updateMenuPosition();

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open, updateMenuPosition]);

  if (variant === 'segmented') {
    return (
      <div className={`${styles.segmented} ${className}`} role="radiogroup" aria-label="界面主题">
        {MODES.map((item) => {
          const active = mode === item;
          const label = item === 'system' ? `自动` : MODE_LABEL[item];
          const title = item === 'system'
            ? `跟随系统（当前：${RESOLVED_LABEL[systemTheme]}）`
            : MODE_FULL_LABEL[item];
          return (
            <button
              key={item}
              type="button"
              role="radio"
              aria-checked={active}
              title={title}
              className={`${styles.segment} ${active ? styles.segmentActive : ''}`}
              onClick={() => setMode(item)}
            >
              <ModeIcon mode={item} size={13} />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  const triggerTitle = mode === 'system'
    ? `主题：跟随系统（当前${RESOLVED_LABEL[resolved]}），点击选择`
    : `主题：${MODE_FULL_LABEL[mode]}，点击选择`;

  const toggleMenu = () => {
    if (open) {
      setOpen(false);
      return;
    }
    updateMenuPosition();
    setOpen(true);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`${styles.toggle} ${compact ? styles.toggleCompact : ''} ${open ? styles.toggleOpen : ''} ${className}`}
        onClick={toggleMenu}
        title={triggerTitle}
        aria-label={triggerTitle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
      >
        <span className={styles.icon}>
          <ModeIcon mode={mode} size={compact ? 15 : 14} />
          {mode === 'system' && (
            <span
              className={`${styles.systemDot} ${resolved === 'light' ? styles.systemDotLight : styles.systemDotDark}`}
              aria-hidden="true"
            />
          )}
        </span>
        <span className={styles.label}>{MODE_LABEL[mode]}</span>
      </button>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="选择界面主题"
          className={styles.menu}
          style={menuStyle}
        >
          {MODES.map((item) => {
            const active = mode === item;
            return (
              <button
                key={item}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`${styles.menuItem} ${active ? styles.menuItemActive : ''}`}
                onClick={() => {
                  setMode(item);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                <ModeIcon mode={item} size={14} />
                <span className={styles.menuItemCopy}>
                  <strong>{MODE_FULL_LABEL[item]}</strong>
                  {item === 'system' && <small>当前 {RESOLVED_LABEL[systemTheme]}</small>}
                </span>
                {active && <Check size={13} className={styles.checkIcon} aria-hidden="true" />}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
