import { HOME_WIDGET_REQUEST_TIMEOUT_MS } from '@/app/server/home-widgets/shared';
import type { HomeWidgetModule, HomeWidgetResult } from '@/app/server/home-widgets/types';

export interface OpenClawWidgetInput {
  gatewayOk: boolean;
  latencyMs?: number | null;
}

export function buildOpenClawHomeWidget(input: OpenClawWidgetInput): HomeWidgetResult {
  const latencyText = input.gatewayOk && typeof input.latencyMs === 'number'
    ? `${Math.max(1, Math.round(input.latencyMs))}ms`
    : '--';
  return {
    id: 'openclaw',
    ok: true,
    stats: [
      { label: '网关', value: input.gatewayOk ? '在线' : '离线', tone: input.gatewayOk ? 'good' : 'warning' },
      { label: '响应', value: latencyText },
    ],
    error: null,
  };
}

/** 网关健康检查地址：从 hook 地址推导同源 /health，避免再新增一个配置项。 */
export function resolveOpenClawHealthUrl(): string {
  const raw = (process.env.OPENCLAW_HOOK_URL ?? '').trim();
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.host}/health`;
  } catch {
    return '';
  }
}

async function fetchGatewayHealth(): Promise<{ ok: boolean; latencyMs: number | null }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOME_WIDGET_REQUEST_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const url = resolveOpenClawHealthUrl();
    if (!url) return { ok: false, latencyMs: null };
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'homeops-home-widget/1.0' },
    });
    return { ok: response.ok, latencyMs: response.ok ? Date.now() - startedAt : null };
  } catch {
    return { ok: false, latencyMs: null };
  } finally {
    clearTimeout(timer);
  }
}

export const openClawHomeWidget: HomeWidgetModule = {
  id: 'openclaw',
  label: 'OpenClaw 网关',
  description: '读取 OpenClaw 网关健康状态与响应延迟。',
  version: 1,
  configKeys: ['OPENCLAW_HOOK_URL'],
  sensitiveConfigKeys: [],
  agentInstructions: '只读查询 OpenClaw 网关健康状态；不得触发 hook 或写操作。',
  async fetch() {
    const health = await fetchGatewayHealth();
    return buildOpenClawHomeWidget({
      gatewayOk: health.ok,
      latencyMs: health.latencyMs,
    });
  },
};
