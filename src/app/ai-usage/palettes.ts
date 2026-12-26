import type { AiUsagePaletteId } from "@/app/types/ai-usage.type";

/**
 * 3D 用量图的赛博配色。
 * 配色是全局配置（后台「AI 用量监控配置」保存 paletteId），前台只负责渲染，
 * 不在页面里逐车选择；车辆身份色（2D 视图的 accountColor）与此无关。
 */

/** 一套赛博配色的定义：强调色（网格/边框/辉光）+ 五档塔色 + 城市辉光中心色。 */
export interface CyberPalette {
  id: AiUsagePaletteId;
  label: string;
  /** 主题强调色：地板网格、卡片边框、辉光、悬停与激活态 */
  accent: string;
  /** 城市整体辉光中心色 */
  glow: string;
  /** 五档塔色：0 = 空（不用作塔色），1 最低 … 4 峰值 */
  levels: [string, string, string, string, string];
}

export const CYBER_PALETTES: CyberPalette[] = [
  {
    id: "matrix",
    label: "电子绿",
    accent: "#39ff88",
    glow: "#39ff88",
    // 阶梯：中低档锁定绿色色相、亮度单调递增（14% / 28% / 46%），
    // 峰值用饱和青柠（而非漂白）表示最热，保住电子绿的荧光感。
    levels: ["#0e1a15", "#0a3d28", "#107f4b", "#15d575", "#a3e635"],
  },
  {
    id: "neon",
    label: "青洋红",
    accent: "#00e5ff",
    glow: "#00e5ff",
    levels: ["#101a2e", "#1b3a8f", "#0e86c4", "#00e5ff", "#ff2ea6"],
  },
  {
    id: "violet",
    label: "紫青柠",
    accent: "#a855f7",
    glow: "#a855f7",
    levels: ["#151029", "#2b1d6b", "#7c3aed", "#22d3ee", "#adff2f"],
  },
];

export const LIGHT_CYBER_PALETTES: CyberPalette[] = [
  {
    id: "matrix",
    label: "电子绿",
    accent: "#047857",
    glow: "#10b981",
    levels: ["#e2e8f0", "#6ee7b7", "#10b981", "#059669", "#0f766e"],
  },
  {
    id: "neon",
    label: "青洋红",
    accent: "#0369a1",
    glow: "#0284c7",
    levels: ["#e2e8f0", "#7dd3fc", "#0284c7", "#0369a1", "#be185d"],
  },
  {
    id: "violet",
    label: "紫青柠",
    accent: "#6d28d9",
    glow: "#7c3aed",
    levels: ["#e2e8f0", "#c4b5fd", "#7c3aed", "#0284c7", "#047857"],
  },
];

/** 默认配色：电子绿。 */
export const DEFAULT_PALETTE = CYBER_PALETTES[0];

/**
 * NetDash maofan 主题专属城市图调色板：
 * 同色相青蓝阶梯，去掉高饱和紫红跳色，深浅色均与 maofan 面板与 --accent 协调。
 */
export const MAOFAN_CITY_THEME_PALETTE: { light: CyberPalette; dark: CyberPalette } = {
  light: {
    id: "neon",
    label: "毛番浅青",
    accent: "#0f7f93",
    glow: "#18a3ba",
    levels: ["#e8eef4", "#b5e3eb", "#56bfd1", "#1692a8", "#0a5766"],
  },
  dark: {
    id: "neon",
    label: "毛番深青",
    accent: "#3ccae0",
    glow: "#3ccae0",
    levels: ["#272d36", "#1a4e5e", "#207b92", "#2db6ce", "#7ce4f2"],
  },
};

const PALETTE_BY_ID = new Map(CYBER_PALETTES.map((palette) => [palette.id, palette]));
const LIGHT_PALETTE_BY_ID = new Map(LIGHT_CYBER_PALETTES.map((palette) => [palette.id, palette]));

/** 按 id 取配色；未知或未配置（如旧数据）回退默认电子绿。 */
export function findPalette(id: string | null | undefined): CyberPalette {
  return (id ? PALETTE_BY_ID.get(id as AiUsagePaletteId) : undefined) ?? DEFAULT_PALETTE;
}

/** 按浅/深主题返回适配后的调色板（保持 id 与 label 不变）。 */
export function resolvePaletteForTheme(
  palette: CyberPalette,
  theme: "light" | "dark",
): CyberPalette {
  if (theme === "dark") return palette;
  return LIGHT_PALETTE_BY_ID.get(palette.id) ?? LIGHT_CYBER_PALETTES[0];
}

export function isPaletteId(value: unknown): value is AiUsagePaletteId {
  return typeof value === "string" && PALETTE_BY_ID.has(value as AiUsagePaletteId);
}

/** 十六进制 → rgba（用于光晕与半透明侧面）。 */
export function withAlpha(hex: string, alpha: number): string {
  const num = parseInt(hex.slice(1), 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 实色混合：t = 0 取 a，t = 1 取 b。 */
function blend(a: string, b: string, t: number): string {
  const parse = (hex: string) => {
    const num = parseInt(hex.slice(1), 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  };
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  const channel = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `#${((channel(ar, br) << 16) | (channel(ag, bg) << 8) | channel(ab, bb)).toString(16).padStart(6, "0")}`;
}

/** 塔身底色：深色用深蓝黑压暗霓虹，浅色用深靛灰营造建筑立体阴影。 */
const DARK_TOWER_BASE = "#060d1c";
const LIGHT_TOWER_BASE = "#1e293b";

/**
 * 侧面压暗比例：低档少混底色、保住亮度，让「刚有用量」的塔也读得出来；
 * 高档多混，和峰值拉开层次。索引 = 档位（0 不会画塔，沿用 1 档比例）。
 */
const SIDE_MIX: Array<{ left: number; right: number }> = [
  { left: 0.52, right: 0.36 },
  { left: 0.52, right: 0.36 },
  { left: 0.6, right: 0.44 },
  { left: 0.68, right: 0.52 },
  { left: 0.74, right: 0.58 },
];

const LIGHT_SIDE_MIX: Array<{ left: number; right: number }> = [
  { left: 0.24, right: 0.12 },
  { left: 0.24, right: 0.12 },
  { left: 0.3, right: 0.16 },
  { left: 0.36, right: 0.2 },
  { left: 0.42, right: 0.24 },
];

const CLEAN_LIGHT_TOWER_BASE = "#334155";
const CLEAN_DARK_TOWER_BASE = "#10141a";

const CLEAN_LIGHT_SIDE_MIX: Array<{ left: number; right: number }> = [
  { left: 0.14, right: 0.07 },
  { left: 0.16, right: 0.08 },
  { left: 0.2, right: 0.1 },
  { left: 0.24, right: 0.13 },
  { left: 0.28, right: 0.16 },
];

const CLEAN_DARK_SIDE_MIX: Array<{ left: number; right: number }> = [
  { left: 0.3, right: 0.18 },
  { left: 0.34, right: 0.2 },
  { left: 0.38, right: 0.22 },
  { left: 0.42, right: 0.25 },
  { left: 0.46, right: 0.28 },
];

export interface TowerFaces {
  top: string;
  topEdge: string;
  left: string;
  right: string;
  edge: string;
}

/** 按调色板、主题与风格生成五档塔面：cyber 透光玻璃/霓虹，clean 克制建筑立体感。 */
export function buildTowerFaces(
  palette: CyberPalette,
  theme: "light" | "dark" = "dark",
  variant: "cyber" | "clean" = "cyber",
): TowerFaces[] {
  const isLight = theme === "light";
  if (variant === "clean") {
    const base = isLight ? CLEAN_LIGHT_TOWER_BASE : CLEAN_DARK_TOWER_BASE;
    const mixes = isLight ? CLEAN_LIGHT_SIDE_MIX : CLEAN_DARK_SIDE_MIX;
    return palette.levels.map((color, level) => {
      const side = mixes[level] ?? mixes[mixes.length - 1];
      if (isLight) {
        return {
          top: color,
          topEdge: withAlpha("#ffffff", 0.72),
          left: withAlpha(blend(color, base, side.left), 0.94),
          right: withAlpha(blend(color, base, side.right), 0.97),
          edge: withAlpha("#0f172a", 0.1),
        };
      }
      return {
        top: color,
        topEdge: withAlpha("#ffffff", 0.32),
        left: withAlpha(blend(color, base, side.left), 0.92),
        right: withAlpha(blend(color, base, side.right), 0.96),
        edge: withAlpha("#ffffff", 0.07),
      };
    });
  }
  const base = isLight ? LIGHT_TOWER_BASE : DARK_TOWER_BASE;
  const mixes = isLight ? LIGHT_SIDE_MIX : SIDE_MIX;
  return palette.levels.map((color, level) => {
    const side = mixes[level] ?? mixes[mixes.length - 1];
    if (isLight) {
      return {
        top: color,
        topEdge: withAlpha("#ffffff", 0.65),
        left: withAlpha(blend(color, base, side.left), 0.86),
        right: withAlpha(blend(color, base, side.right), 0.92),
        edge: withAlpha("#0f172a", 0.16),
      };
    }
    return {
      top: color,
      topEdge: withAlpha("#ffffff", 0.5),
      left: withAlpha(blend(color, base, side.left), 0.58),
      right: withAlpha(blend(color, base, side.right), 0.68),
      edge: blend(color, "#ffffff", 0.12),
    };
  });
}
