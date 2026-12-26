"use client";

import Link from "next/link";
import {
  ArrowLeft,
  BatteryCharging,
  ExternalLink,
  Fuel,
  Gauge,
  X,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  calculateSevenDayRemainingGauge,
  calculateSevenDayUsagePace,
} from "@/app/ai-usage/usage-pace";
import netdash from "@/app/netdash/netdash.module.css";
import styles from "./ai-usage.module.css";
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import type { VehicleEnergyType } from "@/app/types/ai-usage.type";
import type { OpenAiStatus } from "@/app/types/openai-status.type";
import { OpenAiStatusPanel } from "@/app/ai-usage/openai-status-panel";
import { KeyUsage3DCard } from "@/app/ai-usage/key-usage-3d-card";
import { buildDayList } from "@/app/ai-usage/usage-3d-charts";
import { findPalette } from "@/app/ai-usage/palettes";
import type { UsageDimension } from "@/app/ai-usage/key-usage-3d-card";
import { useAiUsageAnalysis } from "@/app/ai-usage/use-usage-analysis";

// ==================== 类型定义 ====================

interface AccountSummary {
  days: number;
  actualDaysUsed: number;
  totalCost: number;
  totalUserCost: number;
  totalStandardCost: number;
  totalRequests: number;
  totalTokens: number;
  avgDailyCost: number;
  avgDailyRequests: number;
  avgDailyTokens: number;
  avgDurationMs: number;
  today: {
    date: string;
    cost: number;
    userCost: number;
    requests: number;
    tokens: number;
  } | null;
  highestCostDay: { date: string; cost: number; requests: number } | null;
  highestRequestDay: { date: string; requests: number; cost: number } | null;
}

interface AccountHistoryPoint {
  date: string;
  label: string;
  requests: number;
  tokens: number;
  cost: number;
  actualCost: number;
  userCost: number;
}

interface UsageWindow {
  utilization: number;
  resetsAt: string | null;
  remainingSeconds: number;
  windowStats: {
    requests: number;
    tokens: number;
    cost: number;
    standardCost: number;
    userCost: number;
  } | null;
}

interface AccountUsageWindows {
  updatedAt: string | null;
  fiveHour: UsageWindow | null;
  sevenDay: UsageWindow | null;
}

interface OpsRateSummary {
  current: number;
  peak: number;
  avg: number;
}

interface OpsPercentiles {
  p50Ms: number | null;
  p90Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  avgMs: number | null;
  maxMs: number | null;
}

interface OpsSystemMetrics {
  capturedAt: string | null;
  cpuUsagePercent: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  memoryUsagePercent: number;
  dbOk: boolean;
  redisOk: boolean;
  goroutineCount: number;
  accountSwitchCount: number;
}

interface OpsThroughputPoint {
  bucketStart: string;
  requestCount: number;
  tokenConsumed: number;
  switchCount: number;
  qps: number;
  tps: number;
}

interface OpsDashboard {
  generatedAt: string | null;
  startTime: string | null;
  endTime: string | null;
  bucket: string;
  healthScore: number;
  successCount: number;
  errorCountTotal: number;
  businessLimitedCount: number;
  requestCountTotal: number;
  tokenConsumed: number;
  sla: number;
  errorRate: number;
  upstreamErrorRate: number;
  upstreamErrorCountExcluding429And529: number;
  upstream429Count: number;
  upstream529Count: number;
  qps: OpsRateSummary;
  tps: OpsRateSummary;
  duration: OpsPercentiles;
  ttft: OpsPercentiles;
  systemMetrics: OpsSystemMetrics | null;
  throughputTrend: OpsThroughputPoint[];
}

interface AccountDashboard {
  id: number;
  label: string;
  energyType: VehicleEnergyType;
  summary: AccountSummary | null;
  history: AccountHistoryPoint[];
  windows: AccountUsageWindows | null;
}

interface KeyTrendPoint {
  date: string;
  requests: number;
  tokens: number;
}

interface KeyDashboard {
  id: number;
  label: string;
  status: string;
  /** 最终归属账号（显式配置优先，否则按分组静态解析） */
  accountId?: number;
  accountSource?: "group";
  /** Key 所在分组 ID */
  groupId?: number;
  /** 分组名称 */
  groupName?: string;
  /** 同组的监控账号；共享 Key 会在相关车辆详情中显示 */
  groupCandidates?: number[];
  todayActualCost: number;
  totalActualCost: number;
  trend: KeyTrendPoint[];
}

interface UsageRankingItem {
  keyId: number;
  label: string;
  actualCost: number;
  requests: number;
  tokens: number;
}

interface UsageRanking {
  startDate: string;
  endDate: string;
  totalActualCost: number;
  totalRequests: number;
  totalTokens: number;
  items: UsageRankingItem[];
}

interface AiUsageRankings {
  daily: SourceResult<UsageRanking>;
  weekly: SourceResult<UsageRanking>;
}

interface SourceResult<T> {
  ok: boolean;
  data: T | null;
  error: string | null;
}

interface KeyDiscoveryStatus {
  status: "ok" | "degraded" | "empty";
  totalKeys: number;
  groups: Array<{
    groupId: number;
    groupName: string;
    accountIds: number[];
    ok: boolean;
    keyCount: number;
    error: string | null;
  }>;
  error: string | null;
}

interface AiUsageData {
  openaiStatus?: OpenAiStatus;
  accounts: Array<SourceResult<AccountDashboard> & { poolId: string | null; poolName: string | null; isDisabled?: boolean }>;
  keys: Array<SourceResult<KeyDashboard>>;
  ops: SourceResult<OpsDashboard>;
  rankings: AiUsageRankings;
  keyDiscovery: KeyDiscoveryStatus;
  updatedAt: number;
}

// 账号主题色（按“车”区分）
const ACCOUNT_COLORS: Record<number, string> = {
  14: "#6ec8ff",
  20: "#f5b85c",
  24: "#afa7f8",
  25: "#66d69b",
};
const UNASSIGNED_COLOR = "#8fa1b3";

function accountColor(accountId: number | undefined): string {
  if (accountId === undefined) return UNASSIGNED_COLOR;
  // 保留现有车辆颜色，新车按身份分配；筛选、重排和单车链接不改变颜色。
  return ACCOUNT_COLORS[accountId] ?? `hsl(${(accountId * 137.508 % 360).toFixed(1)} 65% 70%)`;
}

// ==================== 工具函数 ====================

function formatNumber(num: number): string {
  if (num >= 1000000) return (num / 1000000).toFixed(1) + "M";
  if (num >= 1000) return (num / 1000).toFixed(1) + "K";
  return num.toString();
}

function formatTokens(tokens: number): string {
  if (tokens >= 1000000000) return `${(tokens / 1000000000).toFixed(2)}B`;
  if (tokens >= 1000000) return `${(tokens / 1000000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}K`;
  return String(tokens);
}

function formatCost(cost: number): string {
  if (cost >= 1000) return `$${(cost / 1000).toFixed(2)}K`;
  return `$${cost.toFixed(2)}`;
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "--";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatCountdown(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "已重置";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}D ${h}H`;
  if (h > 0) return `${h}H ${m}M`;
  return `${m}M`;
}

function formatPercent(value: number, digits = 2): string {
  return `${(value * 100).toFixed(digits)}%`;
}

function formatMilliseconds(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "--";
  return `${Math.round(value).toLocaleString("zh-CN")} ms`;
}

function formatHistoryTimestamp(date: string): string {
  return date.slice(5).replace("-", "/");
}

function createChartPath(
  values: number[],
  min: number,
  max: number,
  width = 100,
  height = 34,
): string {
  if (values.length === 0) return "";
  if (!values.some(Number.isFinite)) return "";
  const range = max - min || Math.max(Math.abs(max) * 0.1, 1);
  let path = "";
  let move = true;
  values.forEach((value, index) => {
    if (!Number.isFinite(value)) {
      move = true;
      return;
    }
    const x =
      values.length === 1 ? width : (index / (values.length - 1)) * width;
    const y = height - 3 - ((value - min) / range) * (height - 6);
    path += `${move ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    move = false;
  });
  return path;
}

// ==================== 图表组件 ====================

interface Series {
  label: string;
  color: string;
  values: number[];
  labels?: string[];
  formatValue?: (value: number) => string;
}

// height 为渲染高度（rem），viewBox 固定 34 高
function TrendChart({
  series,
  height = 2,
  scaleMode = "shared",
}: {
  series: Series[];
  height?: number;
  scaleMode?: "shared" | "independent";
}) {
  const [progress, setProgress] = useState<number | null>(null);
  const viewH = 34;
  const allValues = series
    .flatMap((item) => item.values)
    .filter(Number.isFinite);
  const fallback = allValues.length > 0 ? allValues : [0];
  const sharedMin = Math.min(...fallback);
  const sharedMax = Math.max(...fallback);
  const chartSeries = series.map((item) => {
    const finiteValues = item.values.filter(Number.isFinite);
    const seriesFallback = finiteValues.length > 0 ? finiteValues : [0];
    const min =
      scaleMode === "independent" ? Math.min(...seriesFallback) : sharedMin;
    const max =
      scaleMode === "independent" ? Math.max(...seriesFallback) : sharedMax;
    return {
      ...item,
      path: createChartPath(item.values, min, max, 100, viewH),
    };
  });
  const primary = chartSeries[0];
  const hasGaps = (primary?.values ?? []).some(
    (value) => !Number.isFinite(value),
  );
  const areaPath =
    chartSeries.length === 1 && primary?.path && !hasGaps
      ? `${primary.path} L 100 ${viewH} L 0 ${viewH} Z`
      : "";
  const tooltipProgress =
    progress === null ? null : Math.max(0.15, Math.min(0.85, progress));
  const selectPoint = (event: ReactPointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width) return;
    setProgress(
      Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    );
  };

  return (
    <div
      className={styles.miniChart}
      role="img"
      aria-label={series.map((s) => s.label).join("、")}
    >
      <svg
        className={netdash.chartSvg}
        viewBox={`0 0 100 ${viewH}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        style={{ height: `${height}rem` }}
        onPointerDown={selectPoint}
      >
        <line
          className={netdash.chartGridLine}
          x1="0"
          y1={viewH / 3}
          x2="100"
          y2={viewH / 3}
        />
        <line
          className={netdash.chartGridLine}
          x1="0"
          y1={(viewH * 2) / 3}
          x2="100"
          y2={(viewH * 2) / 3}
        />
        {areaPath && (
          <path
            className={netdash.chartArea}
            d={areaPath}
            fill={primary?.color}
          />
        )}
        {chartSeries.map((item) => (
          <path
            key={item.label}
            className={netdash.chartLine}
            d={item.path}
            stroke={item.color}
          />
        ))}
        {progress !== null && (
          <line
            className={netdash.chartCursor}
            x1={progress * 100}
            y1="0"
            x2={progress * 100}
            y2={viewH}
          />
        )}
      </svg>
      {tooltipProgress !== null && (
        <div
          className={netdash.chartTooltip}
          style={{ left: `${tooltipProgress * 100}%` }}
        >
          {chartSeries.map((item) => {
            const index =
              item.values.length <= 1
                ? 0
                : Math.round(progress! * (item.values.length - 1));
            return (
              <span key={item.label}>
                <i style={{ backgroundColor: item.color }} />
                {item.label}{" "}
                {item.labels?.[index] ? `${item.labels[index]} · ` : ""}
                {item.formatValue
                  ? item.formatValue(item.values[index] ?? 0)
                  : formatNumber(item.values[index] ?? 0)}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function VehicleEnergyMark({ energyType }: { energyType: VehicleEnergyType }) {
  if (energyType === "fuel") return <Fuel size={13} aria-hidden="true" />;
  if (energyType === "electric")
    return <BatteryCharging size={14} aria-hidden="true" />;
  if (energyType === "hybrid") {
    return (
      <span className={styles.hybridEnergyMark} aria-hidden="true">
        <Fuel size={11} />
        <Zap size={11} />
      </span>
    );
  }
  return <Gauge size={13} aria-hidden="true" />;
}

function VehicleBackdrop({ energyType }: { energyType: VehicleEnergyType }) {
  return (
    <div
      className={styles.vehicleBackdrop}
      data-energy={energyType}
      aria-hidden="true"
    >
      <svg viewBox="0 0 240 96" focusable="false">
        <path
          className={styles.vehicleBody}
          d="M22 61h15l16-25c3-5 8-8 14-9h75c9 0 16 3 22 9l19 20 25 6c6 2 10 7 10 13v3h-17a20 20 0 0 0-40 0H82a20 20 0 0 0-40 0H22z"
        />
        <path
          className={styles.vehicleCabin}
          d="M61 37c2-3 5-5 9-5h31v24H49zm47-5h31c7 0 12 2 17 7l16 17h-64z"
        />
        <circle className={styles.vehicleWheel} cx="62" cy="77" r="12" />
        <circle className={styles.vehicleWheel} cx="181" cy="77" r="12" />
        <path className={styles.vehicleRoad} d="M12 90h216" />
        <g className={styles.vehicleEnergyGlyph}>
          {energyType === "fuel" ? (
            <>
              <path d="M117 43h15v24h-15zM120 47h9v6h-9zM132 49l5 5v10c0 4 6 4 6 0V51" />
              <path d="m139 51 4-4" />
            </>
          ) : energyType === "electric" ? (
            <>
              <path d="M115 45h25v19h-25zM140 51h4v7h-4z" />
              <path d="m128 48-6 8h6l-4 7 10-10h-6z" />
            </>
          ) : energyType === "hybrid" ? (
            <>
              <path d="M113 45h12v20h-12zM115 48h8v5h-8zM125 50l4 4v9" />
              <path d="m137 46-6 9h6l-4 8 10-11h-6z" />
            </>
          ) : (
            <path d="M113 60a14 14 0 0 1 28 0M127 60l8-8" />
          )}
        </g>
      </svg>
    </div>
  );
}

function UsageGauge({
  label,
  window,
  energyType,
}: {
  label: "5H" | "7D";
  window: UsageWindow;
  energyType: VehicleEnergyType;
}) {
  const utilization = Math.min(100, Math.max(0, window.utilization));
  const remainingGauge =
    label === "7D" ? calculateSevenDayRemainingGauge(utilization) : null;
  const gaugeValue = remainingGauge?.remainingPercent ?? utilization;
  const displayGaugeValue = gaugeValue.toFixed(0);
  const gaugeVerb = remainingGauge ? "剩余" : "已用";
  const sevenDayPace =
    label === "7D"
      ? calculateSevenDayUsagePace(window.utilization, window.remainingSeconds)
      : null;
  const isRemainingDailyLow = sevenDayPace?.isRemainingDailyLow ?? false;
  const quotaColor = remainingGauge
    ? isRemainingDailyLow || remainingGauge.isLow
      ? "var(--signal-red-strong)"
      : "var(--vehicle-accent)"
    : null;
  const gaugeStyle = quotaColor
    ? ({ "--quota-color": quotaColor } as CSSProperties)
    : undefined;
  const remainingGaugeClass = remainingGauge
    ? `${styles.utilBarRemaining} ${remainingGauge.isLow ? styles.utilBarRemainingLow : ""}`
    : "";
  const fillStyle: CSSProperties = {
    width: `${gaugeValue}%`,
    background: quotaColor ?? "var(--vehicle-accent)",
  };
  return (
    <div
      className={styles.windowItem}
      data-energy={energyType}
      data-gauge={remainingGauge ? "remaining" : "used"}
      style={gaugeStyle}
    >
      <span className={styles.windowItemLabel}>
        <VehicleEnergyMark energyType={energyType} />
        <span>{label}</span>
        <b>{label === "7D" ? "周额度" : "短时额度"}</b>
      </span>
      <span
        className={`${styles.utilBar} ${remainingGaugeClass}`}
        role="progressbar"
        aria-label={`${label} 配额${gaugeVerb}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={gaugeValue}
        aria-valuetext={`${gaugeVerb} ${displayGaugeValue}%${isRemainingDailyLow ? "，剩余日均低于 10%" : ""}`}
      >
        <i style={fillStyle} />
      </span>
      <span className={styles.windowItemMeta}>
        <b>
          <small>{gaugeVerb}</small>
          <span>{displayGaugeValue}%</span>
        </b>
        <em>
          {formatCountdown(window.remainingSeconds)} ·{" "}
          {formatDateTime(window.resetsAt)}
        </em>
      </span>
      {sevenDayPace && (
        <span
          className={styles.windowDailyPace}
          aria-label={`7 天额度已用日均 ${sevenDayPace.usedDailyAverage.toFixed(1)}%，剩余日均 ${sevenDayPace.remainingDailyAverage.toFixed(1)}%`}
        >
          <span>
            <small>已用日均</small>
            <b>{sevenDayPace.usedDailyAverage.toFixed(1)}%</b>
          </span>
          <span
            className={
              sevenDayPace.isRemainingDailyLow
                ? styles.windowDailyPaceLow
                : undefined
            }
            aria-label={`剩余日均 ${sevenDayPace.remainingDailyAverage.toFixed(1)}%${sevenDayPace.isRemainingDailyLow ? "，低于 10%" : ""}`}
          >
            <small>剩余日均</small>
            <b>{sevenDayPace.remainingDailyAverage.toFixed(1)}%</b>
          </span>
        </span>
      )}
    </div>
  );
}

function RankingBoard({
  label,
  period,
  accent,
  result,
}: {
  label: string;
  period: string;
  accent: string;
  result: SourceResult<UsageRanking> | null;
}) {
  const ranking = result?.data ?? null;
  const maxCost = Math.max(
    ...(ranking?.items ?? []).map((item) => item.actualCost),
    1,
  );
  return (
    <div
      className={`${styles.rankingBoard} ${result && !result.ok ? styles.rankingBoardDown : ""}`}
    >
      <div className={styles.rankingBoardHead}>
        <div>
          <span style={{ color: accent }}>{period}</span>
          <strong>{label}</strong>
        </div>
        {ranking && (
          <div className={styles.rankingTotals}>
            <span>
              <em>消费</em>
              <b style={{ color: accent }}>
                {formatCost(ranking.totalActualCost)}
              </b>
            </span>
            <span>
              <em>请求</em>
              <b>{formatNumber(ranking.totalRequests)}</b>
            </span>
            <span>
              <em>Tokens</em>
              <b>{formatTokens(ranking.totalTokens)}</b>
            </span>
          </div>
        )}
      </div>

      {result?.error && (
        <div className={netdash.errorLine}>ERR: {result.error}</div>
      )}

      {ranking && ranking.items.length > 0 ? (
        <div className={styles.rankingList}>
          {ranking.items.map((item, index) => (
            <div key={item.keyId} className={styles.rankingRow}>
              <span
                className={`${styles.rankingNo} ${index < 3 ? styles.rankingNoTop : ""}`}
              >
                {String(index + 1).padStart(2, "0")}
              </span>
              <span
                className={styles.rankingIdentity}
                title={`#${item.keyId} ${item.label}`}
              >
                #{item.keyId} {item.label}
              </span>
              <span className={styles.rankingBarTrack}>
                <i
                  style={{
                    width: `${Math.max(2, (item.actualCost / maxCost) * 100)}%`,
                    background: accent,
                  }}
                />
              </span>
              <span className={styles.rankingUsage}>
                {formatNumber(item.requests)} req · {formatTokens(item.tokens)}
              </span>
              <strong className={styles.rankingCost} style={{ color: accent }}>
                {formatCost(item.actualCost)}
              </strong>
            </div>
          ))}
        </div>
      ) : result?.ok ? (
        <div className={netdash.rankEmpty}>该周期暂无用户消费数据</div>
      ) : !result?.error ? (
        <div className={netdash.rankEmpty}>等待排行榜数据...</div>
      ) : null}

      {ranking && (
        <div className={styles.rankingRange}>
          {ranking.startDate} — {ranking.endDate}
        </div>
      )}
    </div>
  );
}

interface VehicleOverviewGaugeProps {
  account: AiUsageData["accounts"][number];
  now: number;
  onOpen: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

/** 总览只显示七日余量与重置时间，完整信息由车辆弹窗承载。 */
function VehicleOverviewGauge({ account, now, onOpen }: VehicleOverviewGaugeProps) {
  const detail = account.data;
  const window = detail?.windows?.sevenDay;
  const resetAt = window?.resetsAt ? Date.parse(window.resetsAt) : NaN;
  const hasResetTime = Number.isFinite(resetAt);
  const isExpired = hasResetTime && resetAt <= now;
  const gauge = account.ok && window && !isExpired
    ? calculateSevenDayRemainingGauge(window.utilization)
    : null;
  const remaining = gauge?.remainingPercent ?? null;
  const remainingSeconds = hasResetTime ? Math.max(0, (resetAt - now) / 1000) : null;
  const countdown = remainingSeconds === null ? "重置时间未知"
    : isExpired ? "已到重置时间 · 等待更新"
      : remainingSeconds < 60 ? "不足 1 分钟后重置"
        : `${formatCountdown(remainingSeconds)} 后重置`;
  const status = account.isDisabled ? "已禁用 · 可查看历史用量" : !account.ok ? "数据不可用" : isExpired ? "等待更新" : remaining === null ? "额度未知" : gauge?.isLow ? "低余量" : "";
  return (
    <button
      type="button"
      className={styles.vehicleOverview}
      style={{ "--vehicle-accent": accountColor(detail?.id) } as CSSProperties}
      data-low={gauge?.isLow ?? false}
      data-unavailable={remaining === null}
      data-disabled={account.isDisabled === true}
      disabled={!detail}
      aria-haspopup="dialog"
      aria-label={`${detail?.label ?? "账号加载失败"}${account.isDisabled ? "，已禁用" : ""}，七日剩余${remaining === null ? "未知" : `${remaining.toFixed(0)}%`}，${countdown}${detail ? "，查看车辆详情" : ""}`}
      onClick={onOpen}
    >
      <span className={styles.overviewHeading}>
        <span title={detail?.label}>{detail?.label ?? "账号加载失败"}</span>
        {account.isDisabled && <span className={styles.disabledBadge}>已禁用</span>}
      </span>
      <span className={styles.overviewIdentity} title={account.poolId ? `已加入共享池「${account.poolName || "共享池"}」，只与同池车辆互相借车` : "未加入共享池，只使用自己的额度"}>#{detail?.id ?? "--"} · {account.poolId ? (account.poolName || "共享池") : "未共享"}</span>
      <svg className={styles.overviewDial} viewBox="0 0 220 140" aria-hidden="true" focusable="false">
        {Array.from({ length: 51 }, (_, index) => (
          <line
            key={index}
            className={styles.dialSegment}
            x1="16"
            y1="112"
            x2="36"
            y2="112"
            transform={`rotate(${index * 3.6} 110 112)`}
            data-filled={remaining !== null && index < Math.round(remaining / 100 * 51)}
          />
        ))}
        <text className={styles.dialValue} x="110" y="103">{remaining === null ? "—" : `${remaining.toFixed(0)}%`}</text>
        <text className={styles.dialCaption} x="110" y="126">七日剩余</text>
      </svg>
      <span className={styles.overviewReset}>{countdown}</span>
      <span className={styles.overviewResetDate}>{hasResetTime ? formatDateTime(window?.resetsAt ?? null) : "—"}</span>
      <span className={styles.overviewHint} title={account.error ?? undefined}>{status || "点击查看详情"}</span>
    </button>
  );
}

interface AccountDetailCardProps {
  account: AiUsageData["accounts"][number];
  showSoloLink?: boolean;
}

/** 单车页和车队弹窗复用原有完整车况。 */
function AccountDetailCard({ account, showSoloLink = false }: AccountDetailCardProps) {
  const detail = account.data;
  const summary = detail?.summary;
  const history = detail?.history ?? [];
  const costHistory = history.map((point) => point.cost);
  const tokenHistory = history.map((point) => point.tokens);
  const historyLabels = history.map((point) =>
    formatHistoryTimestamp(point.date),
  );
  const accent = accountColor(detail?.id);
  const energyType = detail?.energyType ?? "generic";
  const todayValue = summary?.today;
  return (
    <section
      key={detail?.id ?? account.error}
      className={`${netdash.panel} ${styles.panelCompact} ${styles.accountCard} ${!account.ok ? netdash.panelDown : ""}`}
      style={{ "--account-accent": accent } as CSSProperties}
      data-energy={energyType}
      data-disabled={account.isDisabled === true}
    >
      <VehicleBackdrop energyType={energyType} />
      <div
        className={`${netdash.panelHead} ${styles.panelHeadCompact}`}
      >
        <div className={netdash.panelTitle}>
          <span className={netdash.panelTag}>
            GPT ACCOUNT #{detail?.id ?? "--"}
          </span>
          <span
            className={styles.panelNameAccent}
            style={{ color: accent }}
          >
            {detail?.label ?? "账号加载失败"}
          </span>
        </div>
        <span className={styles.borrowingBadge} data-borrowing={Boolean(account.poolId)} title={account.poolId ? `已加入共享池「${account.poolName || "共享池"}」，只与同池车辆互相借车` : "未加入共享池：只使用自己的额度，不借入也不借出"}>
          {account.poolId ? (account.poolName || "共享池") : "未共享"}
        </span>
        <span
          className={`${netdash.panelStatus} ${account.isDisabled ? styles.disabledBadge : account.ok ? netdash.ok : netdash.down}`}
        >
          {account.isDisabled ? "已禁用" : account.ok ? "ONLINE" : "OFFLINE"}
        </span>
      </div>

      {account.error && (
        <div className={netdash.errorLine}>
          ERR: {account.error}
        </div>
      )}

      {detail && (
        <>
          <div className={styles.statRow}>
            <div className={styles.stat}>
              <div className={netdash.statLabel}>今日费用</div>
              <div
                className={styles.statValue}
                style={{ color: accent }}
              >
                {todayValue ? formatCost(todayValue.cost) : "--"}
              </div>
            </div>
            <div className={styles.stat}>
              <div className={netdash.statLabel}>今日请求</div>
              <div className={styles.statValue}>
                {todayValue
                  ? formatNumber(todayValue.requests)
                  : "--"}
              </div>
            </div>
            <div className={styles.stat}>
              <div className={netdash.statLabel}>今日 Tokens</div>
              <div className={styles.statValue}>
                {todayValue
                  ? formatTokens(todayValue.tokens)
                  : "--"}
              </div>
            </div>
            <div className={styles.stat}>
              <div className={netdash.statLabel}>30 天费用</div>
              <div
                className={styles.statValue}
                style={{ color: accent }}
              >
                {summary ? formatCost(summary.totalCost) : "--"}
              </div>
            </div>
          </div>

          <div className={styles.miniStats}>
            <span>
              日均{" "}
              <b>
                {summary ? formatCost(summary.avgDailyCost) : "--"}
              </b>
            </span>
            <span>
              活跃{" "}
              {summary
                ? `${summary.actualDaysUsed}/${summary.days} 天`
                : "--"}
            </span>
            <span>
              最高单日{" "}
              <b>
                {summary?.highestCostDay
                  ? formatCost(summary.highestCostDay.cost)
                  : "--"}
              </b>{" "}
              <em>{summary?.highestCostDay?.date ?? ""}</em>
            </span>
            <span>
              累计{" "}
              <b>
                {summary ? formatTokens(summary.totalTokens) : "--"}
              </b>{" "}
              Tokens
            </span>
          </div>

          <div className={styles.metricGrid}>
            <div
              className={`${styles.metricMini} ${styles.dailyMetric}`}
            >
              <div className={styles.dailyMetricHead}>
                <div className={styles.dailyMetricLegend}>
                  <span>
                    <i style={{ backgroundColor: accent }} />
                    <em>每日费用</em>
                    <b style={{ color: accent }}>
                      {history.length > 0
                        ? formatCost(
                            history[history.length - 1].cost,
                          )
                        : "--"}
                    </b>
                  </span>
                  <span>
                    <i style={{ backgroundColor: "#f5b85c" }} />
                    <em>每日 Tokens</em>
                    <b>
                      {history.length > 0
                        ? formatTokens(
                            history[history.length - 1].tokens,
                          )
                        : "--"}
                    </b>
                  </span>
                </div>
                <span className={netdash.metricLive}>SUB2API</span>
              </div>
              <TrendChart
                height={2.4}
                scaleMode="independent"
                series={[
                  {
                    label: "费用",
                    color: accent,
                    values: costHistory,
                    labels: historyLabels,
                    formatValue: formatCost,
                  },
                  {
                    label: "Tokens",
                    color: "#f5b85c",
                    values: tokenHistory,
                    labels: historyLabels,
                    formatValue: formatTokens,
                  },
                ]}
              />
            </div>
          </div>

          {(detail.windows?.fiveHour ||
            detail.windows?.sevenDay) && (
            <div className={styles.windowRow}>
              {detail.windows.fiveHour && (
                <UsageGauge
                  label="5H"
                  window={detail.windows.fiveHour}
                  energyType={energyType}
                />
              )}
              {detail.windows.sevenDay && (
                <UsageGauge
                  label="7D"
                  window={detail.windows.sevenDay}
                  energyType={energyType}
                />
              )}
            </div>
          )}

          {showSoloLink && (
            <div className={styles.accountCardFooter}>
              <Link className={styles.accountSoloLink} href={`/public/ai-usage?account=${detail.id}`}>
                只看此车 <ExternalLink size={11} aria-hidden="true" />
              </Link>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ==================== 页面组件 ====================

export default function AiUsagePage({
  initialAccountParam,
}: {
  initialAccountParam?: string;
}) {
  const parsedAccountId = Number(initialAccountParam);
  const initialAccountId =
    initialAccountParam !== undefined &&
    /^\d+$/.test(initialAccountParam) &&
    Number.isSafeInteger(parsedAccountId) &&
    parsedAccountId > 0
      ? parsedAccountId
      : undefined;
  const [data, setData] = useState<AiUsageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [selectedAccountId, setSelectedAccountId] = useState<
    number | undefined
  >(initialAccountId);
  const [keyModalOrigin, setKeyModalOrigin] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const isSingleAccountMode = initialAccountParam !== undefined;
  const [now, setNow] = useState(() => Date.now());
  const modalRef = useRef<HTMLElement>(null);
  const modalTrigger = useRef<HTMLButtonElement>(null);
  // 用量分析数据：仅供个人 Key 卡片使用（服务端有 5 分钟缓存）。
  const { analysis, paletteId } = useAiUsageAnalysis(initialAccountParam);
  // 3D 卡片维度：默认小时（一格一小时），可切天（一格一天）
  const [analysisDimension, setAnalysisDimension] = useState<UsageDimension>("hour");
  // 赛博配色：后台全局配置，前台不再逐车选择（默认电子绿）
  const analysisPalette = useMemo(() => findPalette(paletteId), [paletteId]);
  const hourDays = useMemo(
    () =>
      analysis
        ? buildDayList(analysis.hourlyStartDate, analysis.hourlyWindowDays, analysis.endDate)
        : [],
    [analysis],
  );
  const dayDays = useMemo(
    () =>
      analysis
        ? buildDayList(analysis.startDate, analysis.dailyWindowDays, analysis.endDate)
        : [],
    [analysis],
  );

  useEffect(() => {
    // 在同一个页面内往返单车链接时，清除上一视图遗留的弹窗选择。
    const resetSelection = window.setTimeout(() => setSelectedAccountId(initialAccountId), 0);
    return () => window.clearTimeout(resetSelection);
  }, [initialAccountParam, initialAccountId]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const openKeyModal = useCallback(
    (accountId: number, clientX?: number, clientY?: number) => {
      const hasPointerOrigin =
        Number.isFinite(clientX) &&
        Number.isFinite(clientY) &&
        (clientX ?? 0) > 0 &&
        (clientY ?? 0) > 0;
      setKeyModalOrigin(hasPointerOrigin ? { x: clientX!, y: clientY! } : null);
      setSelectedAccountId(accountId);
    },
    [],
  );

  const fetchData = useCallback(async () => {
    try {
      const query =
        initialAccountParam === undefined
          ? ""
          : `?account=${encodeURIComponent(initialAccountParam)}`;
      const res = await fetch(`/api/ai-usage${query}`, { cache: "no-store" });
      const json = await res.json();
      if (json.success && json.data) {
        const nextData = json.data as AiUsageData;
        setData(nextData);
        setSelectedAccountId((current) => {
          if (initialAccountId !== undefined) return initialAccountId;
          if (nextData.accounts.some((account) => account.data?.id === current))
            return current;
          return undefined;
        });
        setLastRefresh(new Date());
        setPageError(null);
      } else {
        setPageError(json.data?.message ?? "获取 AI 用量数据失败");
      }
    } catch (error) {
      setPageError(
        error instanceof Error ? error.message : "获取 AI 用量数据失败",
      );
    } finally {
      setLoading(false);
    }
  }, [initialAccountId, initialAccountParam]);

  useEffect(() => {
    const initial = window.setTimeout(() => void fetchData(), 0);
    const interval = window.setInterval(() => void fetchData(), 60_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [fetchData]);

  useEffect(() => {
    if (isSingleAccountMode || selectedAccountId === undefined) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSelectedAccountId(undefined);
      }
      if (event.key === "Tab") {
        const controls = modalRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex="0"]',
        );
        if (!controls?.length) return;
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || !modalRef.current?.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !modalRef.current?.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape, true);
      modalTrigger.current?.focus({ preventScroll: true });
    };
  }, [isSingleAccountMode, selectedAccountId]);

  if (loading && !data) {
    return (
      <div className={`${netdash.page} ${styles.noHover}`}>
        <div className={netdash.boot}>
          <div className={netdash.bootText}>AIUSAGE.SYS</div>
          <div className={netdash.bootLine}>初始化 sub2api 数据链路...</div>
        </div>
      </div>
    );
  }

  const accounts = data?.accounts ?? [];
  const keys = data?.keys ?? [];

  const opsResult = data?.ops ?? null;
  const ops = opsResult?.data ?? null;
  const rankings = data?.rankings ?? null;

  const selectedAccount =
    selectedAccountId === undefined
      ? undefined
      : accounts.find((account) => account.data?.id === selectedAccountId);
  const selectedKeyAccountId = selectedAccount?.data?.id;
  const visibleKeys =
    selectedKeyAccountId === undefined
      ? []
      : keys.filter(
          (key) =>
            key.data?.accountId === selectedKeyAccountId ||
            key.data?.groupCandidates?.includes(selectedKeyAccountId),
        );
  const visibleKeyTodayCost = visibleKeys.reduce(
    (sum, key) => sum + (key.data?.todayActualCost ?? 0),
    0,
  );
  const visibleActiveKeyCount = visibleKeys.filter(
    (key) => key.data?.status.toLowerCase() === "active",
  ).length;

  // 点击车辆后只显示该车的 Key；共享 Key 在相关车辆详情中复用。
  const groupedKeys: Array<{
    groupId: number;
    label: string;
    color: string;
    items: Array<SourceResult<KeyDashboard>>;
  }> = [];
  const monitoredAccounts = (selectedAccount ? [selectedAccount] : [])
    .filter((account) => account.ok && account.data != null)
    .map((account) => ({ id: account.data!.id, label: account.data!.label }));
  const accountMap = new Map(
    monitoredAccounts.map((account) => [account.id, account.label]),
  );
  const pushGroup = (groupId: number) => {
    const items = [...visibleKeys].sort(
      (left, right) =>
        (right.data?.todayActualCost ?? 0) - (left.data?.todayActualCost ?? 0),
    );
    if (items.length === 0) return;
    groupedKeys.push({
      groupId,
      label: `#${groupId} ${accountMap.get(groupId) ?? "账号"}`,
      color: accountColor(groupId),
      items,
    });
  };
  for (const account of monitoredAccounts) pushGroup(account.id);

  const systems = [
    { name: "SUB2API", ok: Boolean(data && pageError === null) },
    { name: "OPS", ok: Boolean(opsResult?.ok) },
    {
      name: "ACCOUNTS",
      ok: accounts.length > 0 && accounts.every((account) => account.ok),
    },
    {
      name: "KEYS",
      ok:
        data?.keyDiscovery.status !== "degraded" && keys.every((key) => key.ok),
    },
    { name: "RANK", ok: Boolean(rankings?.daily.ok && rankings.weekly.ok) },
  ];

  return (
    <div
      className={`${netdash.page} ${styles.noHover} ${styles.classicMode}`}
    >
      {/* 顶部系统栏 */}
      <header className={netdash.topbar}>
        <div className={netdash.brand}>
          <span className={netdash.brandMark}>◈</span>
          <span className={netdash.brandName}>AIUSAGE</span>
          <span className={netdash.brandVer}>.SYS</span>
        </div>
        <div className={netdash.sysLights}>
          {systems.map((system) => (
            <div key={system.name} className={netdash.sysLight}>
              <span
                className={`${netdash.light} ${system.ok ? netdash.lightOn : netdash.lightOff}`}
              />
              <span className={netdash.lightLabel}>{system.name}</span>
            </div>
          ))}
        </div>
        <div className={netdash.clock}>
          <span className={netdash.clockTime}>
            {(lastRefresh ?? new Date()).toLocaleTimeString("zh-CN", {
              hour12: false,
            })}
          </span>
          <Link className={styles.managementLink} href={`/public/ai-usage?view=settings${initialAccountParam ? `&account=${encodeURIComponent(initialAccountParam)}` : ''}`}>
            管理配置
          </Link>
          <Link className={netdash.backLink} href="/">
            EXIT
          </Link>
        </div>
      </header>

      <main className={styles.main}>
        {isSingleAccountMode && (
          <div className={styles.singleModeBar}>
            <span>
              <i style={{ background: accountColor(initialAccountId) }} />{" "}
              SINGLE CAR · #{initialAccountParam}
            </span>
            <Link href="/public/ai-usage">
              <ArrowLeft size={12} aria-hidden="true" /> 查看全部车辆
            </Link>
          </div>
        )}
        {pageError && (
          <div className={`${netdash.errorLine} ${styles.pageError}`}>
            ERR: {pageError}
          </div>
        )}

        <OpenAiStatusPanel status={data?.openaiStatus} />

        {/* sub2api 运维监控：官方 snapshot-v2 近 1 小时快照 */}
        <section
          className={`${netdash.panel} ${styles.opsPanel} ${opsResult && !opsResult.ok ? netdash.panelDown : ""}`}
        >
          <div className={`${netdash.panelHead} ${styles.opsPanelHead}`}>
            <div className={netdash.panelTitle}>
              <span className={netdash.panelTag}>OPS MONITOR · 1H WINDOW</span>
              <span className={styles.opsPanelName}>运维监控</span>
            </div>
            <div className={styles.opsPanelMeta}>
              {ops && (
                <span>
                  {formatDateTime(ops.startTime)} —{" "}
                  {formatDateTime(ops.endTime)} · {ops.bucket.toUpperCase()}
                </span>
              )}
              <span
                className={`${netdash.panelStatus} ${!opsResult?.ok || !ops || ops.healthScore < 70 ? netdash.down : ops.healthScore >= 90 ? netdash.ok : styles.opsStatusWarning}`}
              >
                {!opsResult?.ok
                  ? "OFFLINE"
                  : ops && ops.healthScore >= 90
                    ? "HEALTHY"
                    : ops
                      ? "AT RISK"
                      : "WAITING"}
              </span>
            </div>
          </div>

          {opsResult?.error && (
            <div className={netdash.errorLine}>ERR: {opsResult.error}</div>
          )}

          {ops ? (
            <>
              <div className={styles.opsGrid}>
                <div className={styles.opsHealthCard}>
                  <div className={styles.opsCardEyebrow}>SYSTEM</div>
                  {ops.systemMetrics && (
                    <div className={styles.opsSystemMini}>
                      <span>
                        <em>CPU</em>
                        <b>{ops.systemMetrics.cpuUsagePercent.toFixed(1)}%</b>
                      </span>
                      <span>
                        <em>MEM</em>
                        <b>
                          {ops.systemMetrics.memoryUsagePercent.toFixed(1)}%
                        </b>
                      </span>
                      <span
                        className={
                          ops.systemMetrics.dbOk
                            ? styles.opsGood
                            : styles.opsBad
                        }
                      >
                        <em>DB</em>
                        <b>{ops.systemMetrics.dbOk ? "OK" : "ERR"}</b>
                      </span>
                      <span
                        className={
                          ops.systemMetrics.redisOk
                            ? styles.opsGood
                            : styles.opsBad
                        }
                      >
                        <em>REDIS</em>
                        <b>{ops.systemMetrics.redisOk ? "OK" : "ERR"}</b>
                      </span>
                    </div>
                  )}
                </div>

                <div className={styles.opsMetricGrid}>
                  <div className={styles.opsMetricCard}>
                    <span>
                      SLA <small>排除业务限制</small>
                    </span>
                    <strong
                      style={{ color: ops.sla >= 0.99 ? "#66d69b" : "#ff6b73" }}
                    >
                      {formatPercent(ops.sla, 3)}
                    </strong>
                    <i className={styles.opsMeter}>
                      <b
                        style={{
                          width: `${Math.min(100, Math.max(0, ops.sla * 100))}%`,
                        }}
                      />
                    </i>
                    <em>
                      异常 {ops.errorCountTotal} · 限制{" "}
                      {ops.businessLimitedCount}
                    </em>
                  </div>
                  <div className={styles.opsMetricCard}>
                    <span>请求错误</span>
                    <strong
                      style={{
                        color: ops.errorRate > 0.01 ? "#ff6b73" : "#66d69b",
                      }}
                    >
                      {formatPercent(ops.errorRate)}
                    </strong>
                    <em>上游错误 {formatPercent(ops.upstreamErrorRate)}</em>
                    <small>
                      429 {ops.upstream429Count} · 529 {ops.upstream529Count}
                    </small>
                  </div>
                  <div className={styles.opsMetricCard}>
                    <span>
                      请求时长 <small>P99</small>
                    </span>
                    <strong>{formatMilliseconds(ops.duration.p99Ms)}</strong>
                    <em>P90 {formatMilliseconds(ops.duration.p90Ms)}</em>
                    <small>AVG {formatMilliseconds(ops.duration.avgMs)}</small>
                  </div>
                  <div className={styles.opsMetricCard}>
                    <span>
                      TTFT <small>P99</small>
                    </span>
                    <strong style={{ color: "#f5b85c" }}>
                      {formatMilliseconds(ops.ttft.p99Ms)}
                    </strong>
                    <em>P90 {formatMilliseconds(ops.ttft.p90Ms)}</em>
                    <small>AVG {formatMilliseconds(ops.ttft.avgMs)}</small>
                  </div>
                </div>
              </div>

              <div className={styles.opsFooter}>
                <span>
                  <em>UPSTREAM CORE ERR</em>
                  <b>{ops.upstreamErrorCountExcluding429And529}</b>
                </span>
                <span>
                  <em>SUCCESS / TOTAL</em>
                  <b>
                    {ops.successCount} / {ops.requestCountTotal}
                  </b>
                </span>
                <span>
                  <em>DURATION MAX</em>
                  <b>{formatMilliseconds(ops.duration.maxMs)}</b>
                </span>
                <span>
                  <em>TTFT P50</em>
                  <b>{formatMilliseconds(ops.ttft.p50Ms)}</b>
                </span>
                {ops.systemMetrics && (
                  <span>
                    <em>RUNTIME</em>
                    <b>
                      {ops.systemMetrics.goroutineCount} goroutines ·{" "}
                      {ops.systemMetrics.accountSwitchCount} switches
                    </b>
                  </span>
                )}
              </div>
            </>
          ) : !opsResult?.error ? (
            <div className={netdash.rankEmpty}>
              等待 sub2api 运维监控快照...
            </div>
          ) : null}
        </section>

        {/* QPS/TPS 并发趋势 */}
        <section
          className={`${netdash.panel} ${styles.throughputPanel} ${opsResult && !opsResult.ok ? netdash.panelDown : ""}`}
        >
          <div className={netdash.panelHead}>
            <div className={netdash.panelTitle}>
              <span className={netdash.panelTag}>THROUGHPUT TREND · 1H WINDOW</span>
              <span className={netdash.panelName}>每秒趋势</span>
            </div>
            <span className={`${netdash.panelStatus} ${opsResult?.ok ? netdash.ok : netdash.down}`}>
              {opsResult?.ok ? "TRACKING" : "OFFLINE"}
            </span>
          </div>

          {opsResult?.error && (
            <div className={netdash.errorLine}>ERR: {opsResult.error}</div>
          )}

          {ops && ops.throughputTrend.length > 0 ? (
            <div className={styles.throughputChart}>
              <div className={styles.throughputLegend}>
                <span className={styles.qpsLegend}><em></em>QPS</span>
                <span className={styles.tpsLegend}><em></em>TPS</span>
              </div>
              <svg viewBox="0 0 800 200" className={styles.throughputSvg}>
                <defs>
                  <linearGradient id="qpsGradient" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="var(--blue)" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="var(--blue)" stopOpacity="0.05" />
                  </linearGradient>
                  <linearGradient id="tpsGradient" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="var(--green)" stopOpacity="0.3" />
                    <stop offset="100%" stopColor="var(--green)" stopOpacity="0.05" />
                  </linearGradient>
                </defs>
                {(() => {
                  const points = ops.throughputTrend;
                  const maxQps = Math.max(...points.map(p => p.qps), 1);
                  const maxTps = Math.max(...points.map(p => p.tps), 1);
                  const maxValue = Math.max(maxQps, maxTps);
                  const width = 800;
                  const height = 200;
                  const padding = { top: 10, right: 10, bottom: 30, left: 10 };
                  const chartWidth = width - padding.left - padding.right;
                  const chartHeight = height - padding.top - padding.bottom;

                  const qpsPath = points.map((p, i) => {
                    const x = padding.left + (i / (points.length - 1)) * chartWidth;
                    const y = padding.top + chartHeight - (p.qps / maxValue) * chartHeight;
                    return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                  }).join(' ');

                  const tpsPath = points.map((p, i) => {
                    const x = padding.left + (i / (points.length - 1)) * chartWidth;
                    const y = padding.top + chartHeight - (p.tps / maxValue) * chartHeight;
                    return `${i === 0 ? 'M' : 'L'} ${x} ${y}`;
                  }).join(' ');

                  const qpsArea = qpsPath + ` L ${width - padding.right} ${height - padding.bottom} L ${padding.left} ${height - padding.bottom} Z`;
                  const tpsArea = tpsPath + ` L ${width - padding.right} ${height - padding.bottom} L ${padding.left} ${height - padding.bottom} Z`;

                  return (
                    <>
                      <path d={qpsArea} fill="url(#qpsGradient)" />
                      <path d={qpsPath} fill="none" stroke="var(--blue)" strokeWidth="2" />
                      <path d={tpsArea} fill="url(#tpsGradient)" />
                      <path d={tpsPath} fill="none" stroke="var(--green)" strokeWidth="2" />
                    </>
                  );
                })()}
              </svg>
              <div className={styles.throughputStats}>
                <div>
                  <span>QPS</span>
                  <strong>{ops.qps.current.toFixed(2)}</strong>
                  <small>峰值 {ops.qps.peak.toFixed(2)} · 均值 {ops.qps.avg.toFixed(2)}</small>
                </div>
                <div>
                  <span>TPS</span>
                  <strong>{ops.tps.current.toFixed(2)}</strong>
                  <small>峰值 {ops.tps.peak.toFixed(2)} · 均值 {ops.tps.avg.toFixed(2)}</small>
                </div>
              </div>
            </div>
          ) : !opsResult?.error ? (
            <div className={netdash.rankEmpty}>等待吞吐量数据...</div>
          ) : null}
        </section>

        {/* 平均耗时分布 */}
        <section
          className={`${netdash.panel} ${styles.latencyPanel} ${opsResult && !opsResult.ok ? netdash.panelDown : ""}`}
        >
          <div className={netdash.panelHead}>
            <div className={netdash.panelTitle}>
              <span className={netdash.panelTag}>RESPONSE TIME · PERCENTILES</span>
              <span className={netdash.panelName}>平均耗时分布</span>
            </div>
            <span className={`${netdash.panelStatus} ${opsResult?.ok ? netdash.ok : netdash.down}`}>
              {opsResult?.ok ? "TRACKING" : "OFFLINE"}
            </span>
          </div>

          {opsResult?.error && (
            <div className={netdash.errorLine}>ERR: {opsResult.error}</div>
          )}

          {ops && ops.duration ? (
            <div className={styles.latencyGrid}>
              <div className={styles.latencyCard}>
                <span className={styles.latencyLabel}>P50</span>
                <strong className={styles.latencyValue}>{ops.duration.p50Ms !== null ? `${ops.duration.p50Ms.toFixed(0)}ms` : '-'}</strong>
              </div>
              <div className={styles.latencyCard}>
                <span className={styles.latencyLabel}>P90</span>
                <strong className={styles.latencyValue}>{ops.duration.p90Ms !== null ? `${ops.duration.p90Ms.toFixed(0)}ms` : '-'}</strong>
              </div>
              <div className={styles.latencyCard}>
                <span className={styles.latencyLabel}>P95</span>
                <strong className={styles.latencyValue}>{ops.duration.p95Ms !== null ? `${ops.duration.p95Ms.toFixed(0)}ms` : '-'}</strong>
              </div>
              <div className={styles.latencyCard}>
                <span className={styles.latencyLabel}>P99</span>
                <strong className={styles.latencyValue}>{ops.duration.p99Ms !== null ? `${ops.duration.p99Ms.toFixed(0)}ms` : '-'}</strong>
              </div>
              <div className={styles.latencyCard}>
                <span className={styles.latencyLabel}>AVG</span>
                <strong className={styles.latencyValue}>{ops.duration.avgMs !== null ? `${ops.duration.avgMs.toFixed(0)}ms` : '-'}</strong>
              </div>
              <div className={styles.latencyCard}>
                <span className={styles.latencyLabel}>MAX</span>
                <strong className={`${styles.latencyValue} ${styles.latencyMax}`}>{ops.duration.maxMs !== null ? `${ops.duration.maxMs.toFixed(0)}ms` : '-'}</strong>
              </div>
            </div>
          ) : !opsResult?.error ? (
            <div className={netdash.rankEmpty}>等待响应时间数据...</div>
          ) : null}
        </section>

        {/* 单车页保留完整车况，车队总览使用统一的半圆仪表。 */}
        <div
          className={
            isSingleAccountMode ? styles.singleAccountWorkspace : undefined
          }
        >
          <div
            className={`${styles.accountGrid} ${isSingleAccountMode ? styles.accountGridSingle : styles.vehicleOverviewGrid}`}
            aria-label="GPT 账号车队总览"
          >
            {(isSingleAccountMode
              ? selectedAccount
                ? [selectedAccount]
                : []
              : accounts
            ).map((account) => {
              return isSingleAccountMode ? (
                <AccountDetailCard key={account.data?.id ?? account.error} account={account} />
              ) : (
                <VehicleOverviewGauge
                  key={account.data?.id ?? account.error}
                  account={account}
                  now={now}
                  onOpen={(event) => {
                    if (!account.data) return;
                    modalTrigger.current = event.currentTarget;
                    openKeyModal(account.data.id, event.detail > 0 ? event.clientX : undefined, event.detail > 0 ? event.clientY : undefined);
                  }}
                />
              );
            })}
            {accounts.length === 0 && (
              <section className={`${netdash.panel} ${netdash.panelDown}`}>
                <div className={netdash.panelHead}>
                  <div className={netdash.panelTitle}>
                    <span className={netdash.panelTag}>GPT ACCOUNT</span>
                    <span className={netdash.panelName}>未配置账号</span>
                  </div>
                  <span className={`${netdash.panelStatus} ${netdash.down}`}>
                    EMPTY
                  </span>
                </div>
                <div className={netdash.rankEmpty}>
                  没有可展示的监控账号，请前往管理页配置。
                </div>
              </section>
            )}
          </div>

          {/* 点击仪表展开完整车况和 Key；单车模式直接展开。 */}
          {selectedAccount && (
            <>
              {!isSingleAccountMode && (
                <div
                  className={styles.keyModalBackdrop}
                  style={
                    {
                      "--modal-accent": accountColor(selectedKeyAccountId),
                    } as CSSProperties
                  }
                  onMouseDown={() => setSelectedAccountId(undefined)}
                  aria-hidden="true"
                />
              )}
              <section
                className={`${netdash.panel} ${styles.keysPanel} ${!isSingleAccountMode ? styles.keyModal : ""}`}
                style={
                  {
                    "--cyber-accent": analysisPalette.accent,
                    "--modal-accent": accountColor(selectedKeyAccountId),
                    "--modal-origin-x": keyModalOrigin
                      ? `${keyModalOrigin.x}px`
                      : "50vw",
                    "--modal-origin-y": keyModalOrigin
                      ? `${keyModalOrigin.y}px`
                      : "50vh",
                  } as CSSProperties
                }
                ref={modalRef}
                role={!isSingleAccountMode ? "dialog" : undefined}
                aria-modal={!isSingleAccountMode ? true : undefined}
                aria-labelledby={
                  !isSingleAccountMode ? "key-telemetry-title" : undefined
                }
              >
                {!isSingleAccountMode && (
                  <div className={styles.keyModalScan} aria-hidden="true" />
                )}
                <div className={netdash.panelHead}>
                  <div className={netdash.panelTitle}>
                    <span className={netdash.panelTag}>
                      CAR #{selectedAccount.data?.id ?? "--"} · API KEYS
                    </span>
                    <span
                      id={
                        !isSingleAccountMode ? "key-telemetry-title" : undefined
                      }
                      className={netdash.panelName}
                    >
                      {selectedAccount.data?.label ?? "当前车辆"} · {isSingleAccountMode ? "Key 详情" : "车辆详情"}
                    </span>
                  </div>
                  <div className={styles.keyModalActions}>
                    <div className={styles.dimensionSwitch} role="group" aria-label="3D 图维度">
                      <button
                        type="button"
                        className={styles.dimensionButton}
                        data-active={analysisDimension === "hour"}
                        onClick={() => setAnalysisDimension("hour")}
                      >
                        小时
                      </button>
                      <button
                        type="button"
                        className={styles.dimensionButton}
                        data-active={analysisDimension === "day"}
                        onClick={() => setAnalysisDimension("day")}
                      >
                        天
                      </button>
                    </div>
                    <span
                      className={`${netdash.panelStatus} ${data?.keyDiscovery.status === "degraded" || !visibleKeys.every((key) => key.ok) ? netdash.down : netdash.ok}`}
                    >
                      {data?.keyDiscovery.status === "degraded"
                        ? "DEGRADED"
                        : visibleKeys.length === 0
                          ? "AUTO · EMPTY"
                          : `${visibleKeys.length} KEYS`}
                    </span>
                    {!isSingleAccountMode && (
                      <button
                        type="button"
                        className={styles.keyModalClose}
                        onClick={() => setSelectedAccountId(undefined)}
                        autoFocus
                      >
                        <X size={14} aria-hidden="true" /> CLOSE <kbd>ESC</kbd>
                      </button>
                    )}
                  </div>
                </div>

                {!isSingleAccountMode && (
                  <div className={styles.modalAccountDetail}>
                    <AccountDetailCard account={selectedAccount} showSoloLink />
                  </div>
                )}

                {!isSingleAccountMode && (
                  <div className={styles.keyModalSummary}>
                    <span>
                      <em>DISCOVERED</em>
                      <b>{visibleKeys.length}</b>
                      <small>GROUP KEYS</small>
                    </span>
                    <span>
                      <em>ACTIVE</em>
                      <b>{visibleActiveKeyCount}</b>
                      <small>READY TO SERVE</small>
                    </span>
                    <span>
                      <em>TODAY COST</em>
                      <b>{formatCost(visibleKeyTodayCost)}</b>
                      <small>KEY AGGREGATION</small>
                    </span>
                  </div>
                )}

                {data?.keyDiscovery.error && (
                  <div className={netdash.errorLine}>
                    ERR: {data.keyDiscovery.error}
                  </div>
                )}
                {groupedKeys.length === 0 ? (
                  <div className={netdash.rankEmpty}>
                    当前账号没有可明确归属的 Key。共享分组及其他车辆的 Key
                    不在此处展示。
                  </div>
                ) : (
                  <div
                    className={`${styles.keyGroups} ${isSingleAccountMode ? styles.keyGroupsSingle : ""}`}
                  >
                    {groupedKeys.map((group) => (
                      <div key={group.groupId} className={styles.keyGroup}>
                        <div className={styles.keyGroupHead}>
                          <span
                            className={styles.keyGroupDot}
                            style={{
                              background: group.color,
                              boxShadow: `0 0 6px ${group.color}`,
                            }}
                          />
                          <span className={styles.keyGroupName}>
                            {group.label}
                          </span>
                          <span className={styles.keyGroupCount}>
                            {group.items.length} 个 Key
                          </span>
                        </div>
                        <div className={styles.keyGrid}>
                          {group.items.map((key) => {
                            const detail = key.data;
                            const color = group.color;
                            const keySeries = detail
                              ? analysis?.keys.find((item) => item.keyId === detail.id) ?? null
                              : null;
                            return (
                              <div
                                key={key.error ?? detail?.id ?? "key"}
                                className={`${styles.keyCard} ${!key.ok ? netdash.panelDown : ""}`}
                              >
                                {/* 卡片只有 3D 图：姓名/分组/费用/统计全部在图内四角，不再重复展示 */}
                                {detail && keySeries && hourDays.length > 0 ? (
                                  <KeyUsage3DCard
                                    keyId={detail.id}
                                    keyLabel={detail.label}
                                    groupLabel={
                                      detail.groupId
                                        ? `G${detail.groupId}${detail.groupCandidates ? " · 共享" : ""}`
                                        : "无分组"
                                    }
                                    inactive={detail.status.toLowerCase() !== "active"}
                                    color={color}
                                    dimension={analysisDimension}
                                    palette={analysisPalette}
                                    hourly={keySeries.hourly}
                                    daily={keySeries.daily}
                                    hourDays={hourDays}
                                    dayDays={dayDays}
                                    todayCost={detail.todayActualCost}
                                    totalCost={detail.totalActualCost}
                                  />
                                ) : (
                                  <div className={netdash.rankEmpty}>
                                    {detail ? "等待用量分析数据..." : "Key 数据加载失败"}
                                  </div>
                                )}
                                {key.error && (
                                  <div className={styles.keyCardError}>
                                    ERR: {key.error}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </div>

        {/* 上方已配置监控 Key 的实际消费排行榜：当天与近 7 日 */}
        <section className={`${netdash.panel} ${styles.rankingsPanel}`}>
          <div className={netdash.panelHead}>
            <div className={netdash.panelTitle}>
              <span className={netdash.panelTag}>MONITORED KEY SPENDING</span>
              <span className={netdash.panelName}>
                {isSingleAccountMode
                  ? "当前车辆 Key 消费排行榜"
                  : "全车队 Key 消费排行榜"}
              </span>
            </div>
            <span
              className={`${netdash.panelStatus} ${rankings?.daily.ok && rankings.weekly.ok ? netdash.ok : netdash.down}`}
            >
              {rankings?.daily.ok && rankings.weekly.ok
                ? "TRACKING"
                : rankings
                  ? "DEGRADED"
                  : "WAITING"}
            </span>
          </div>
          <div className={styles.rankingBoards}>
            <RankingBoard
              label="日排行榜"
              period="TODAY"
              accent="#6ec8ff"
              result={rankings?.daily ?? null}
            />
            <RankingBoard
              label="周排行榜"
              period="LAST 7 DAYS"
              accent="#f5b85c"
              result={rankings?.weekly ?? null}
            />
          </div>
        </section>
      </main>
    </div>
  );
}
