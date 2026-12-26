"use client";

import { useId, useMemo, useState } from "react";
import styles from "@/app/ai-usage/ai-usage.module.css";
import {
  DEFAULT_PALETTE,
  buildTowerFaces,
  resolvePaletteForTheme,
  withAlpha,
} from "@/app/ai-usage/palettes";
import { useTheme } from "@/app/components/ThemeProvider";
import type { CyberPalette } from "@/app/ai-usage/palettes";
import type { CSSProperties, ReactNode } from "react";

// ==================== 类型定义 ====================

type AnalysisMetric = "requests" | "tokens" | "cost" | "bytes" | "count";

export interface TrendPoint {
  date: string;
  requests: number;
  tokens: number;
  cost: number;
}

/** 一个格子（一小时或一天） */
export interface UsageCell {
  /** 悬停提示里显示的标签，如 `2026-09-20 06:00` 或 `2026-09-16` */
  label: string;
  value: number;
  /** 悬停提示附加行（如上下行分开统计时的明细），可选 */
  detail?: string;
}

/** [列][行] 网格；列沿长轴向右下，行沿进深向左下，行 0 在最里（后排）。 */
export type UsageGrid = Array<Array<UsageCell | null>>;

const METRIC_LABELS: Record<AnalysisMetric, string> = {
  requests: "请求",
  tokens: "Tokens",
  cost: "费用",
  bytes: "流量",
  count: "在线",
};

// ==================== 颜色与分档 ====================

type HeatThresholds = [number, number, number];

/** GitHub 同款分档：按非零值的 25/50/75 分位数切桶，让颜色分布贴近数据形态。 */
function computeHeatThresholds(cells: UsageCell[]): HeatThresholds {
  const values = cells
    .map((cell) => cell.value)
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  if (values.length === 0) return [1, 1, 1];
  const pick = (p: number) => values[Math.min(values.length - 1, Math.floor(values.length * p))];
  return [pick(0.25), pick(0.5), pick(0.75)];
}

/** 数值 → 档位（0 表示空格）。 */
function heatLevel(value: number, thresholds: HeatThresholds): number {
  if (value <= 0) return 0;
  if (value <= thresholds[0]) return 1;
  if (value <= thresholds[1]) return 2;
  if (value <= thresholds[2]) return 3;
  return 4;
}


// ==================== 数据工具 ====================

/** 生成网格天列表（含起止边界收敛）。 */
export function buildDayList(startDate: string, windowDays: number, endDate: string): string[] {
  const days: string[] = [];
  const start = new Date(`${startDate}T00:00:00`);
  const end = new Date(`${endDate}T00:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];
  for (let index = 0; index < windowDays; index += 1) {
    const current = new Date(start.getTime() + index * 86_400_000);
    if (current.getTime() > end.getTime()) break;
    days.push(current.toISOString().slice(0, 10));
  }
  return days;
}

/** 把按天趋势整理成格子序列（一格一天），用于统计与天维度网格。 */
export function buildDayCells(
  points: TrendPoint[],
  metric: Exclude<AnalysisMetric, "bytes" | "count">,
  days: string[],
): UsageCell[] {
  const map = new Map<string, number>();
  for (const point of points) {
    const day = point.date.slice(0, 10);
    map.set(day, (map.get(day) ?? 0) + point[metric]);
  }
  return days.map((day) => ({ label: day, value: map.get(day) ?? 0 }));
}

/** 小时维度网格：列 = 24 小时，行 = 天（行 0 为最早一天，在最里）。 */
export function buildHourGrid(
  points: TrendPoint[],
  metric: Exclude<AnalysisMetric, "bytes" | "count">,
  days: string[],
): UsageGrid {
  const map = new Map<string, number>();
  for (const point of points) {
    if (point.date.length <= 10) continue;
    const day = point.date.slice(0, 10);
    const hour = Number(point.date.slice(11, 13));
    if (!Number.isFinite(hour)) continue;
    const key = `${day}|${hour}`;
    map.set(key, (map.get(key) ?? 0) + point[metric]);
  }
  return Array.from({ length: 24 }, (_, hour) =>
    days.map((day) => ({
      label: `${day} ${String(hour).padStart(2, "0")}:00`,
      value: map.get(`${day}|${hour}`) ?? 0,
    })),
  );
}

/** 星期序号：0 = 周一 … 6 = 周日。 */
function weekdayIndex(day: string): number {
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return 0;
  return (date.getDay() + 6) % 7;
}

/** 天维度网格（GitHub 贡献图布局）：列 = 周（自旧到新），行 = 星期（0 周一 … 6 周日）。 */
export function buildDayGrid(cells: UsageCell[]): UsageGrid {
  const grid: UsageGrid = [];
  let column: Array<UsageCell | null> = new Array(7).fill(null);
  let row = cells.length > 0 ? weekdayIndex(cells[0].label) : 0;
  for (const cell of cells) {
    column[row] = cell;
    row += 1;
    if (row > 6) {
      grid.push(column);
      column = new Array(7).fill(null);
      row = 0;
    }
  }
  if (column.some((item) => item !== null)) grid.push(column);
  return grid;
}

export function formatCompact(value: number): string {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toString();
}

function formatFullMetric(metric: AnalysisMetric, value: number): string {
  if (metric === "cost") return `$${value.toLocaleString("zh-CN", { maximumFractionDigits: 2 })}`;
  if (metric === "count") return `${Math.round(value).toLocaleString("zh-CN")} 台`;
  if (metric === "bytes") {
    if (value >= 1e9) return `${(value / 1e9).toFixed(2)} GB`;
    if (value >= 1e6) return `${(value / 1e6).toFixed(1)} MB`;
    if (value >= 1e3) return `${(value / 1e3).toFixed(1)} KB`;
    return `${value} B`;
  }
  return value.toLocaleString("zh-CN");
}

// ==================== 3D 图 ====================

interface IsoPoint {
  x: number;
  y: number;
}

interface IsoQuad {
  a: IsoPoint;
  b: IsoPoint;
  c: IsoPoint;
  d: IsoPoint;
}

/**
 * 塔浪与整卡 CRT 扫描同步（见 .crtCard::before / @keyframes crtCardScan）：
 * 周期 6.5s，扫描带高为卡片的 26%，translateY 从 -120% 到 460%（相对带高）。
 * 扫描带扫到哪一层高度，那一层的塔正好涨到最高。
 */
const CRT_SCAN_PERIOD = 6.5;
const CRT_BAND_HEIGHT = 0.26;
const CRT_TRAVEL_FROM = -1.2;
const CRT_TRAVEL_TO = 4.6;
const CRT_BAND_TRAVEL = (CRT_TRAVEL_TO - CRT_TRAVEL_FROM) * CRT_BAND_HEIGHT;
const CRT_BAND_OFFSET = CRT_TRAVEL_FROM * CRT_BAND_HEIGHT + CRT_BAND_HEIGHT / 2;
/** 卡片高度 ≈ 0.4rem(上内边距) + chartHeightRem(图) + 0.5rem(下内边距) */
const CRT_CARD_TOP_REM = 0.4;
const CRT_CHART_HEIGHT_REM = 10;

/** 塔浪相位：扫描带中心扫到卡片高度 p（0 顶部 → 1 底部）时，塔涨到最高。 */
function waveDelayForHeight(p: number): number {
  const reachesAt = (CRT_SCAN_PERIOD * (p - CRT_BAND_OFFSET)) / CRT_BAND_TRAVEL;
  // 波浪动画在半个周期处最高，所以 delay = 到达时间 - 半个周期
  return reachesAt - CRT_SCAN_PERIOD / 2;
}

/**
 * 赛博城市：等距 3D 用量图（列沿长轴向右下、行沿进深向左下，行 0 在最里）。
 * - 地板是霓虹线框网格，格子不再画瓦片；
 * - 有用量的格子升起玻璃塔身，塔顶为霓虹实色（越热越亮，峰值洋红）；
 * - 城市下方有整体辉光，悬停高亮并显示具体时间与数值。
 * 维度：小时（列 = 24 小时、行 = 天）或天（列 = 周、行 = 星期）。
 */
export function Usage3DChart({
  grid,
  metric,
  overlay,
  palette = DEFAULT_PALETTE,
  themePalette,
  variant = "cyber",
  inactive = false,
  chartHeightRem = CRT_CHART_HEIGHT_REM,
  waveScale = 1.2,
}: {
  grid: UsageGrid;
  metric: AnalysisMetric;
  overlay?: ReactNode;
  palette?: CyberPalette;
  /** 可选：按浅/深主题直接指定调色板（用于 maofan 清洁模式等自定义主题） */
  themePalette?: { light: CyberPalette; dark: CyberPalette };
  /** 视觉变体：cyber=赛博 CRT 风格（默认，供 AI 用量），clean=现代极简建筑风格（供 NetDash） */
  variant?: "cyber" | "clean";
  /** 非 ACTIVE 的 Key：整卡置灰 */
  inactive?: boolean;
  /** 图表高度（rem）：卡片布局按该高度换算 CRT 波峰相位，默认 10 */
  chartHeightRem?: number;
  /** 塔浪振幅（峰值 scaleY），默认 1.2；数据平坦时可调大让波动更明显 */
  waveScale?: number;
}) {
  const { resolved } = useTheme();
  const isClean = variant === "clean";
  const activePalette = useMemo(
    () => (themePalette ? themePalette[resolved] : resolvePaletteForTheme(palette, resolved)),
    [palette, resolved, themePalette],
  );
  const [hover, setHover] = useState<{ col: number; row: number } | null>(null);
  const rawId = useId();
  const glowId = `city-glow-${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const flatCells = useMemo(() => grid.flat().filter((cell): cell is UsageCell => cell !== null), [grid]);
  const towerFaces = useMemo(
    () => buildTowerFaces(activePalette, resolved, variant),
    [activePalette, resolved, variant],
  );
  const thresholds = useMemo(() => computeHeatThresholds(flatCells), [flatCells]);
  const maxValue = useMemo(
    () => Math.max(...flatCells.map((cell) => cell.value), 0),
    [flatCells],
  );

  // 等距投影参数：略扁的镜头，宽卡片中填充更好
  const HW = 14.5; // 每列水平位移
  const HH = 4.2; // 每行垂直位移
  const MAX_H = 42; // 最大柱高
  const BAR = 0.72; // 塔底占格比例
  const cols = grid.length;
  const rows = grid[0]?.length ?? 0;

  const project = (gx: number, gy: number, gz = 0): IsoPoint => ({
    x: (gx - gy) * HW,
    y: (gx + gy) * HH - gz,
  });

  const quadPath = (quad: IsoQuad) =>
    `M${quad.a.x},${quad.a.y} L${quad.b.x},${quad.b.y} L${quad.c.x},${quad.c.y} L${quad.d.x},${quad.d.y} Z`;

  /** 格 (col,row) 在高度 z 处的四角：a 后角、b 右角、c 前角、d 左角。 */
  const cellQuad = (col: number, row: number, z: number, scale: number): IsoQuad => {
    const half = scale / 2;
    return {
      a: project(col - half, row - half, z),
      b: project(col + half, row - half, z),
      c: project(col + half, row + half, z),
      d: project(col - half, row + half, z),
    };
  };

  const barHeight = (value: number) =>
    value > 0 && maxValue > 0 ? 6 + Math.sqrt(value / maxValue) * (MAX_H - 6) : 0;

  const renderCell = (col: number, row: number) => {
    const cell = grid[col]?.[row];
    if (!cell) return null;
    const height = barHeight(cell.value);
    const isHovered = hover?.col === col && hover?.row === row;
    const faces = towerFaces[heatLevel(cell.value, thresholds)];
    const base = cellQuad(col, row, 0, BAR);
    const top = cellQuad(col, row, height, BAR);
    // 塔浪相位：卡片 CRT 扫描带扫到该格的屏幕高度时，这一格正好涨到最高
    const ground = project(col, row, 0);
    const svgRatio = vbH > 0 ? (ground.y - vbY) / vbH : 0.5;
    const cardHeightRem = CRT_CARD_TOP_REM + 0.5 + chartHeightRem;
    const cardRatio = (CRT_CARD_TOP_REM + chartHeightRem * svgRatio) / cardHeightRem;
    const waveDelay = waveDelayForHeight(cardRatio).toFixed(2);

    return (
      <g
        key={cell.label}
        className={isClean ? styles.analysisBarGroup : `${styles.analysisBarGroup} ${styles.analysisColumnWave}`}
        data-hover={isHovered}
        style={isClean ? undefined : ({
          // 与整卡 CRT 扫描同步（周期、相位都对齐）
          "--wave-delay": `${waveDelay}s`,
          "--wave-scale": String(waveScale),
        } as CSSProperties)}
        onPointerEnter={() => setHover({ col, row })}
        onPointerLeave={() =>
          setHover((current) => (current && current.col === col && current.row === row ? null : current))
        }
      >
        {height > 0 && (
          <>
            {/* 塔顶光晕（仅赛博变体渲染） */}
            {!isClean && (
              <path
                className={styles.analysisHalo}
                d={quadPath(cellQuad(col, row, height, BAR * 1.5))}
                fill={withAlpha(faces.top, 0.18)}
              />
            )}
            {/* 左侧面 */}
            <path
              d={quadPath({ a: base.d, b: base.c, c: top.c, d: top.d })}
              fill={faces.left}
              stroke={faces.edge}
              strokeWidth="0.35"
            />
            {/* 右侧面 */}
            <path
              d={quadPath({ a: base.b, b: base.c, c: top.c, d: top.b })}
              fill={faces.right}
              stroke={faces.edge}
              strokeWidth="0.35"
            />
            {/* 塔顶 */}
            <path d={quadPath(top)} fill={faces.top} stroke={faces.topEdge} strokeWidth="0.3" />
          </>
        )}
        {/* 全格悬停捕获（空格子也能查看 0 值） */}
        <path d={quadPath(cellQuad(col, row, 0, 1))} className={styles.analysisBarHit} />
      </g>
    );
  };

  /** 地板：沿两个轴的霓虹线框网格（含外框）。 */
  const floorLines = () => {
    const lines: ReactNode[] = [];
    for (let row = 0; row <= rows; row += 1) {
      const from = project(-0.5, row - 0.5);
      const to = project(cols - 0.5, row - 0.5);
      lines.push(
        <line key={`r${row}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} className={styles.analysisGridLine} />,
      );
    }
    for (let col = 0; col <= cols; col += 1) {
      const from = project(col - 0.5, -0.5);
      const to = project(col - 0.5, rows - 0.5);
      lines.push(
        <line key={`c${col}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} className={styles.analysisGridLine} />,
      );
    }
    return lines;
  };

  const hoveredCell = hover ? grid[hover.col]?.[hover.row] ?? undefined : undefined;
  const leftBack = project(-0.5, rows - 0.5);
  const rightBack = project(cols - 0.5, -0.5);
  // 顶部预留余量：赛博模式需容纳波浪峰值 + 光晕，清洁模式保持紧致舒展
  const peakHeight = isClean ? MAX_H + 8 : MAX_H * 1.2 + 10;
  const vbX = leftBack.x - 6;
  const vbY = -peakHeight;
  const vbW = rightBack.x - leftBack.x + 12;
  const vbH = (cols + rows - 1) * HH + peakHeight + 14;

  return (
    <div
      className={styles.analysis3DWrap}
      data-variant={variant}
      data-inactive={inactive ? "true" : undefined}
      style={{ "--cyber-accent": activePalette.accent } as CSSProperties}
    >
      <svg
        className={styles.analysis3DChart}
        style={{ height: `${chartHeightRem}rem` }}
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        role="img"
        aria-label={`${flatCells.length} 格${METRIC_LABELS[metric]}用量 3D 城市图`}
      >
        {!isClean && (
          <>
            <defs>
              <radialGradient id={glowId}>
                <stop offset="0%" stopColor={activePalette.glow} stopOpacity={resolved === "light" ? "0.1" : "0.18"} />
                <stop offset="60%" stopColor={activePalette.accent} stopOpacity={resolved === "light" ? "0.03" : "0.06"} />
                <stop offset="100%" stopColor={activePalette.glow} stopOpacity="0" />
              </radialGradient>
            </defs>
            {/* 城市整体辉光（缓慢呼吸） */}
            <ellipse
              className={styles.analysisCityGlow}
              cx={(leftBack.x + rightBack.x) / 2}
              cy={(leftBack.y + rightBack.y) / 2 + MAX_H * 0.3}
              rx={(rightBack.x - leftBack.x) * 0.55}
              ry={(cols + rows) * HH * 0.5}
              fill={`url(#${glowId})`}
            />
          </>
        )}
        {/* 线框地板 */}
        <g className={isClean ? styles.analysisFloorClean : styles.analysisFloor}>{floorLines()}</g>
        {/* 按行（后→前）绘制保证前后遮挡正确 */}
        {Array.from({ length: rows }, (_, row) => (
          <g key={`row-${row}`}>
            {Array.from({ length: cols }, (_, col) => renderCell(col, row))}
          </g>
        ))}
      </svg>
      {/* 整卡 CRT：仅赛博变体渲染 */}
      {!isClean && <div className={styles.crtCard} aria-hidden="true" />}
      <div
        className={isClean ? styles.analysisTooltip : `${styles.analysisTooltip} ${styles.crtPanel}`}
        data-visible={hoveredCell !== undefined}
      >
        {hoveredCell && (
          <>
            <b>{hoveredCell.label}</b>
            <span>
              {METRIC_LABELS[metric]} {formatFullMetric(metric, hoveredCell.value)}
            </span>
            {hoveredCell.detail && <span>{hoveredCell.detail}</span>}
          </>
        )}
      </div>
      {overlay}
    </div>
  );
}
