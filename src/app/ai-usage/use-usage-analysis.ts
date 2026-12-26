"use client";

import { useCallback, useEffect, useState } from "react";
import { isPaletteId } from "@/app/ai-usage/palettes";
import type { AiUsagePaletteId } from "@/app/types/ai-usage.type";
import type { TrendPoint } from "@/app/ai-usage/usage-3d-charts";

export interface AnalysisKeySeries {
  keyId: number;
  label: string;
  accountId?: number;
  groupId?: number;
  /** 近 7 天小时粒度 */
  hourly: TrendPoint[];
  /** 近 49 天（7 周）天粒度 */
  daily: TrendPoint[];
}

export interface AnalysisModelStat {
  model: string;
  requests: number;
  tokens: number;
  cost: number;
}

export interface AiUsageAnalysis {
  startDate: string;
  endDate: string;
  hourlyStartDate: string;
  hourlyWindowDays: number;
  dailyWindowDays: number;
  aggregate: {
    daily: TrendPoint[];
    models: AnalysisModelStat[];
  };
  keys: AnalysisKeySeries[];
  failures: string[];
  updatedAt: number;
}

interface UseAiUsageAnalysisResult {
  analysis: AiUsageAnalysis | null;
  /** 后台配置的全局 3D 配色；未配置或响应过旧时为 null（由调用方回退默认） */
  paletteId: AiUsagePaletteId | null;
  loading: boolean;
  error: string | null;
}

/**
 * 拉取用量分析数据（全部汇总 + 每个监控 Key 的小时/按天趋势）。
 * 总览面板与个人卡片共用同一次请求；服务端自带 5 分钟缓存，前端对齐 3 分钟轮询。
 */
export function useAiUsageAnalysis(accountParam?: string): UseAiUsageAnalysisResult {
  const [analysis, setAnalysis] = useState<AiUsageAnalysis | null>(null);
  const [paletteId, setPaletteId] = useState<AiUsagePaletteId | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchAnalysis = useCallback(
    async (isInitial: boolean) => {
      if (isInitial) setLoading(true);
      try {
        const query = accountParam === undefined ? "" : `?account=${encodeURIComponent(accountParam)}`;
        const res = await fetch(`/api/ai-usage/analysis${query}`, { cache: "no-store" });
        const json = await res.json();
        // 路由包裹 SUCCESS：{ success, data: { ok, data: AiUsageAnalysis, error, paletteId } }
        const result = json.data as { ok?: boolean; data?: AiUsageAnalysis; error?: string | null; paletteId?: string } | undefined;
        if (json.success && result?.ok && result.data) {
          setAnalysis(result.data);
          setPaletteId(isPaletteId(result.paletteId) ? result.paletteId : null);
          setError(null);
        } else {
          setError(result?.error ?? json.data?.message ?? "获取用量分析数据失败");
        }
      } catch (fetchError) {
        setError(fetchError instanceof Error ? fetchError.message : "获取用量分析数据失败");
      } finally {
        setLoading(false);
      }
    },
    [accountParam],
  );

  useEffect(() => {
    const initial = window.setTimeout(() => void fetchAnalysis(true), 0);
    const interval = window.setInterval(() => void fetchAnalysis(false), 180_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [fetchAnalysis]);

  return { analysis, paletteId, loading, error };
}
