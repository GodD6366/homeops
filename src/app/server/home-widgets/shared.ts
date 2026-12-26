import type { HomeWidgetId } from '@/app/types/home-service.type';
import type { HomeWidgetResult } from '@/app/server/home-widgets/types';

export type UnknownRecord = Record<string, unknown>;

export const HOME_WIDGET_REQUEST_TIMEOUT_MS = 6_000;

export function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function asNumber(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function formatCompactNumber(value: number): string {
  return new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}

export function formatTrafficValue(value: unknown): string {
  if (typeof value === 'string') return value;
  const bytes = asNumber(value);
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index < 2 ? 0 : 1)} ${units[index]}`;
}

export function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/** 环境变量优先，其次卡片 origin，最后模块默认地址。 */
export function resolveServiceBaseUrl(envValue: string | undefined, serviceUrl: string | undefined, fallback: string): string {
  return normalizeBaseUrl(envValue?.trim() || serviceUrl?.trim() || fallback);
}

/** 把启动时间（秒或毫秒）格式化成运行时长。不足 1 分钟按 1 分显示。 */
export function formatRuntime(start: number, now = Date.now()): string {
  const startMs = start > 1e12 ? start : start * 1000;
  const minutes = Math.floor(Math.max(0, now - startMs) / 60_000);
  const days = Math.floor(minutes / 1440);
  if (days >= 1) return `${days}天`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 1) return `${hours}时`;
  return `${Math.max(1, minutes)}分`;
}

export function failedWidget(id: HomeWidgetId, message: string): HomeWidgetResult {
  return { id, ok: false, stats: [], error: message };
}
