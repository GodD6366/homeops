"use client";

import { useMemo } from "react";
import styles from "@/app/ai-usage/ai-usage.module.css";
import { DEFAULT_PALETTE } from "@/app/ai-usage/palettes";
import { Usage3DChart, buildDayCells, buildDayGrid, buildHourGrid, formatCompact } from "@/app/ai-usage/usage-3d-charts";
import type { CyberPalette } from "@/app/ai-usage/palettes";
import type { TrendPoint } from "@/app/ai-usage/usage-3d-charts";

/** 3D 图维度：小时（一格一小时）或天（一格一天）。 */
export type UsageDimension = "hour" | "day";

interface KeyUsage3DCardProps {
  keyId: number;
  keyLabel: string;
  /** 形如 `G16`（只留分组标识，不再带车名与状态） */
  groupLabel?: string;
  color: string;
  dimension: UsageDimension;
  /** 赛博配色（全局配置，默认电子绿） */
  palette?: CyberPalette;
  /** 近 7 天小时粒度趋势 */
  hourly: TrendPoint[];
  /** 近 49 天（7 周）按天趋势 */
  daily: TrendPoint[];
  /** 小时维度网格的天列表（自旧到新） */
  hourDays: string[];
  /** 天维度网格的天列表（自旧到新） */
  dayDays: string[];
  todayCost: number;
  totalCost: number;
  /** 非 ACTIVE：整卡置灰 */
  inactive?: boolean;
}

function formatCost(value: number): string {
  return `$${value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * 个人（Key）用量 3D 卡片：整张卡就是 3D 图 + 图内四角信息。
 * - 小时维度（默认）：列 = 24 小时，行 = 天，一格 = 一小时
 * - 天维度：列 = 周，行 = 星期，一格 = 一天
 * 图内：左上今日/累计费用，右上 Total / This week / Best day，左下姓名与分组。
 */
export function KeyUsage3DCard({
  keyId,
  keyLabel,
  groupLabel,
  color,
  dimension,
  palette = DEFAULT_PALETTE,
  hourly,
  daily,
  hourDays,
  dayDays,
  todayCost,
  totalCost,
  inactive = false,
}: KeyUsage3DCardProps) {
  const grid = useMemo(() => {
    if (dimension === "hour") return buildHourGrid(hourly, "tokens", hourDays);
    return buildDayGrid(buildDayCells(daily, "tokens", dayDays));
  }, [dimension, hourly, daily, hourDays, dayDays]);

  const stats = useMemo(() => {
    const total = daily.reduce((sum, point) => sum + point.tokens, 0);
    const thisWeek = daily.slice(-7).reduce((sum, point) => sum + point.tokens, 0);
    let best = 0;
    for (const point of daily) if (point.tokens > best) best = point.tokens;
    return { total, thisWeek, best };
  }, [daily]);

  return (
    <Usage3DChart
      grid={grid}
      metric="tokens"
      palette={palette}
      inactive={inactive}
      overlay={
        <>
          {/* 右上角：用量统计（CRT 屏幕） */}
          <div className={`${styles.analysisOverlayTopRight} ${styles.crtPanel}`}>
            <div>
              <em>{formatCompact(stats.total)}</em>
              <small>Total</small>
            </div>
            <div>
              <em>{formatCompact(stats.thisWeek)}</em>
              <small>This week</small>
            </div>
            <div>
              <em>{stats.best > 0 ? formatCompact(stats.best) : "--"}</em>
              <small>Best day</small>
            </div>
          </div>
          {/* 左上角：姓名（CRT 投影：屏面 + 扫描线 + 光锥 + 投影底座） */}
          <div className={styles.analysisOverlayTopLeft}>
            <span className={styles.crtName}>
              <span className={`${styles.crtPanel} ${styles.crtNameScreen}`}>
                <strong className={styles.crtNameText}>{keyLabel}</strong>
              </span>
              <span className={styles.crtNameBeam} aria-hidden="true" />
              <span className={styles.crtNameEmitter} aria-hidden="true" />
            </span>
          </div>
          {/* 左下角：Key 标识 + 今日/累计费用（CRT 屏幕） */}
          <div className={`${styles.analysisOverlayBottomLeft} ${styles.crtPanel}`}>
            <span className={styles.analysisOverlayId}>
              #{keyId}
              {groupLabel ? ` · ${groupLabel}` : ""}
            </span>
            <span className={styles.analysisOverlayCostRow}>
              <span>
                <em>今日</em>
                <b style={{ color }}>{formatCost(todayCost)}</b>
              </span>
              <span>
                <em>累计</em>
                <b>{formatCost(totalCost)}</b>
              </span>
            </span>
          </div>
        </>
      }
    />
  );
}
