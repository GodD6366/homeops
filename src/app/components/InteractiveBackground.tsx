'use client';

import { useEffect, useRef } from 'react';

import styles from '@/app/components/interactive-background.module.css';

const GRID_SPACING = 24;
const POINTER_RADIUS = 190;

type Rgb = { r: number; g: number; b: number };

function parseHex(value: string): Rgb | null {
  const hex = value.trim().replace('#', '');
  if (hex.length === 3) {
    return {
      r: parseInt(hex[0] + hex[0], 16),
      g: parseInt(hex[1] + hex[1], 16),
      b: parseInt(hex[2] + hex[2], 16),
    };
  }
  if (hex.length === 6) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  return null;
}

/**
 * 全屏点阵交互背景：
 * 24px 点阵网格平时是低对比小方点，鼠标 190px 范围内的点会变成主题强调色圆点，
 * 并随指针缓动。遵循 prefers-reduced-motion，不拦截指针事件。
 */
export default function InteractiveBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false };

    let width = 0;
    let height = 0;
    let dpr = 1;
    let accent: Rgb = { r: 0, g: 111, b: 255 };
    let isDark = false;
    let rafId = 0;
    let lastTime = performance.now();

    const readTheme = () => {
      const style = getComputedStyle(document.documentElement);
      accent = parseHex(style.getPropertyValue('--accent')) ?? accent;
      isDark = document.documentElement.dataset.theme === 'dark';
    };

    const draw = (time: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (time - lastTime) / 1000));
      lastTime = time;
      const ease = reduceMotion.matches ? 1 : 1 - Math.exp(-10 * dt);
      pointer.x += (pointer.tx - pointer.x) * ease;
      pointer.y += (pointer.ty - pointer.y) * ease;

      ctx.clearRect(0, 0, width, height);

      const base = isDark ? '255,255,255' : '15,23,42';
      const accentColor = `${accent.r},${accent.g},${accent.b}`;
      let row = 0;
      for (let py = GRID_SPACING / 2; py < height; py += GRID_SPACING, row += 1) {
        let col = 0;
        for (let px = GRID_SPACING / 2; px < width; px += GRID_SPACING, col += 1) {
          const major = row % 5 === 0 && col % 5 === 0;
          const dist = pointer.active
            ? Math.hypot(px - pointer.x, py - pointer.y)
            : POINTER_RADIUS + 1;
          if (dist < POINTER_RADIUS) {
            const intensity = Math.pow(1 - dist / POINTER_RADIUS, 1.8);
            const dotRadius = (major ? 1.45 : 0.95) + intensity * 1.1;
            const alpha = (isDark ? 0.14 : 0.1) + intensity * (isDark ? 0.56 : 0.48);
            ctx.fillStyle = `rgba(${accentColor},${alpha})`;
            ctx.beginPath();
            ctx.arc(px, py, dotRadius, 0, Math.PI * 2);
            ctx.fill();
          } else {
            const dotRadius = major ? 1.25 : 0.85;
            const alpha = major ? 0.14 : isDark ? 0.055 : 0.06;
            ctx.fillStyle = `rgba(${base},${alpha})`;
            ctx.fillRect(px - dotRadius, py - dotRadius, dotRadius * 2, dotRadius * 2);
          }
        }
      }
    };

    const frame = (time: number) => {
      rafId = 0;
      draw(time);
      if (pointer.active && Math.hypot(pointer.tx - pointer.x, pointer.ty - pointer.y) > 0.4) {
        rafId = requestAnimationFrame(frame);
      }
    };

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(performance.now());
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      pointer.tx = event.clientX;
      pointer.ty = event.clientY;
      if (!pointer.active) {
        pointer.x = pointer.tx;
        pointer.y = pointer.ty;
        pointer.active = true;
      }
      if (reduceMotion.matches) {
        draw(performance.now());
      } else if (!rafId) {
        rafId = requestAnimationFrame(frame);
      }
    };

    const onPointerLeave = () => {
      pointer.active = false;
      cancelAnimationFrame(rafId);
      rafId = 0;
      draw(performance.now());
    };

    const onVisibilityChange = () => {
      if (document.hidden) onPointerLeave();
    };

    const themeObserver = new MutationObserver(() => {
      readTheme();
      draw(performance.now());
    });

    readTheme();
    resize();
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave);
    document.addEventListener('visibilitychange', onVisibilityChange);
    reduceMotion.addEventListener('change', onPointerLeave);

    return () => {
      cancelAnimationFrame(rafId);
      themeObserver.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      reduceMotion.removeEventListener('change', onPointerLeave);
    };
  }, []);

  return <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />;
}
