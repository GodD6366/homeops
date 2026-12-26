import { isFeatureEnabled } from '@/app/server/features/features.server';
import {
  asString,
  failedWidget,
  isRecord,
} from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule, HomeWidgetResult, HomeWidgetStat } from '@/app/server/home-widgets/types';
import { getLatestWanSpeedtestForWidget } from '@/app/server/netdash-speedtest.server';

export interface MySpeedSample {
  ping: number;
  download: number;
  upload: number;
  created: string;
}

export interface MySpeedThresholds {
  download: number | null;
  upload: number | null;
  maxLatencyMs?: number | null;
}

function finiteNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function positiveNumber(value: unknown): number | null {
  const parsed = finiteNumber(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}

/** 大于等于 100 Mbps 取整，避免 124.9 显示成 125 却按未达标上色。 */
function roundedMbps(value: number): number {
  return value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
}

function formatMbps(value: number): string {
  const shown = roundedMbps(value);
  return shown >= 100 ? `${shown.toFixed(0)}M` : `${shown.toFixed(1)}M`;
}

function formatAge(created: string, now: number): string {
  const time = Date.parse(created);
  if (!Number.isFinite(time)) return '--';
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes}分`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}时`;
  return `${Math.floor(hours / 24)}天`;
}

function speedTone(value: number, threshold: number | null): HomeWidgetStat['tone'] {
  if (threshold === null) return 'normal';
  return roundedMbps(value) >= threshold ? 'good' : 'warning';
}

export function parseMySpeedTests(value: unknown): MySpeedSample[] {
  if (!Array.isArray(value)) throw new Error('测速列表无效');
  const samples: MySpeedSample[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const ping = finiteNumber(item.ping);
    const download = finiteNumber(item.download);
    const upload = finiteNumber(item.upload);
    const created = asString(item.created);
    if (ping === null || download === null || upload === null || !created) continue;
    samples.push({ ping, download, upload, created });
  }
  return samples;
}

export function parseMySpeedThresholds(value: unknown): MySpeedThresholds {
  if (!isRecord(value)) return { download: null, upload: null };
  return {
    download: positiveNumber(value.download),
    upload: positiveNumber(value.upload),
    maxLatencyMs: positiveNumber(value.maxLatencyMs),
  };
}

export function buildMySpeedHomeWidget(
  samples: readonly MySpeedSample[],
  thresholds: MySpeedThresholds = { download: null, upload: null },
  now = Date.now(),
): HomeWidgetResult {
  const latest = [...samples].sort((left, right) => Date.parse(right.created) - Date.parse(left.created))[0];
  if (!latest || (latest.download <= 0 && latest.upload <= 0)) {
    return failedWidget('myspeed', latest ? '最近一次测速失败' : '暂无测速记录');
  }
  const latencyLimit = thresholds.maxLatencyMs ?? 50;
  return {
    id: 'myspeed',
    ok: true,
    stats: [
      { label: '下行', value: formatMbps(latest.download), tone: speedTone(latest.download, thresholds.download) },
      { label: '上行', value: formatMbps(latest.upload), tone: speedTone(latest.upload, thresholds.upload) },
      { label: '延迟', value: `${Math.round(latest.ping)}ms`, tone: latest.ping > latencyLimit ? 'warning' : 'normal' },
      { label: '测于', value: formatAge(latest.created, now) },
    ],
    error: null,
  };
}

export const myspeedHomeWidget: HomeWidgetModule = {
  id: 'myspeed',
  label: '网络测速',
  description: '读取内置测速最近一次宽带下载、上传与延迟（旧 id myspeed 兼容，不依赖外部 MySpeed 服务）。',
  version: 1,
  configKeys: [],
  sensitiveConfigKeys: [],
  agentInstructions: '只读查询内置测速最近一次外网宽带结果；不得触发新的测速、修改定时策略或告警阈值。',
  async fetch() {
    if (!(await isFeatureEnabled('netdash'))) return failedWidget('myspeed', '网络测速已停用');
    const { samples, thresholds } = await getLatestWanSpeedtestForWidget();
    return buildMySpeedHomeWidget(samples, thresholds);
  },
};
