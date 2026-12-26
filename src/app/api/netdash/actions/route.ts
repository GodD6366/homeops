import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { createAdGuardClientFromEnv } from '@/app/server/netdash-adguard.server';
import { invalidateNetDashCache, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { normalizeNetDashMac } from '@/app/server/netdash-config.server';
import { renameNetDashDevice } from '@/app/server/netdash-device-store.server';
import {
  setNikkiAccessMode,
  setNikkiDeviceManaged,
  type NikkiAccessMode,
} from '@/app/server/netdash-nikki.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

type NetDashAction =
  | {
    service: 'nikki';
    action: 'set-device-managed';
    mac: string;
    enabled: boolean;
  }
  | {
    service: 'nikki';
    action: 'set-mode';
    mode: NikkiAccessMode;
  }
  | {
    service: 'adguard';
    action: 'set-protection';
    enabled: boolean;
    durationMs?: number;
  }
  | {
    service: 'netdash';
    action: 'rename-device';
    deviceKey: string;
    name: string;
  };

const ALLOWED_PAUSE_DURATIONS = new Set([5, 15, 60].map((minutes) => minutes * 60 * 1000));
const NIKKI_MODES = new Set<NikkiAccessMode>(['whitelist', 'all', 'none']);

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function parseAction(value: unknown): NetDashAction | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  if (body.service === 'nikki' && body.action === 'set-device-managed') {
    if (typeof body.enabled !== 'boolean' || typeof body.mac !== 'string') return null;
    const mac = normalizeNetDashMac(body.mac);
    if (!mac) return null;
    return {
      service: 'nikki',
      action: 'set-device-managed',
      mac,
      enabled: body.enabled,
    };
  }
  if (body.service === 'nikki' && body.action === 'set-mode') {
    if (typeof body.mode !== 'string' || !NIKKI_MODES.has(body.mode as NikkiAccessMode)) return null;
    return {
      service: 'nikki',
      action: 'set-mode',
      mode: body.mode as NikkiAccessMode,
    };
  }
  if (body.service === 'adguard' && body.action === 'set-protection') {
    if (typeof body.enabled !== 'boolean') return null;
    const durationMs = body.durationMs === undefined ? undefined : Number(body.durationMs);
    if (durationMs !== undefined && (!Number.isFinite(durationMs) || !ALLOWED_PAUSE_DURATIONS.has(durationMs))) {
      return null;
    }
    return {
      service: 'adguard',
      action: 'set-protection',
      enabled: body.enabled,
      durationMs,
    };
  }
  if (body.service === 'netdash' && body.action === 'rename-device') {
    if (typeof body.deviceKey !== 'string' || typeof body.name !== 'string') return null;
    const deviceKey = body.deviceKey.trim();
    const name = body.name.trim();
    if (!deviceKey || !name || name.length > 80) return null;
    return {
      service: 'netdash',
      action: 'rename-device',
      deviceKey,
      name,
    };
  }
  return null;
}

export const POST = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可执行此操作' }, { status: 403, headers: CORS_HEADERS });
  }
  await applyAppConfigEnvOverrides();
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: CORS_HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: CORS_HEADERS });
  }

  let action: NetDashAction | null = null;
  try {
    action = parseAction(await request.json());
  } catch {
    return ERROR({ message: '请求内容不是有效 JSON' }, { status: 400, headers: CORS_HEADERS });
  }
  if (!action) {
    return ERROR({ message: '操作参数无效' }, { status: 400, headers: CORS_HEADERS });
  }

  try {
    if (action.service === 'nikki') {
      if (action.action === 'set-device-managed') {
        const result = await setNikkiDeviceManaged(action.mac, action.enabled);
        return SUCCESS({
          message: action.enabled
            ? `设备 ${result.mac} 已加入 Nikki 代理白名单`
            : `设备 ${result.mac} 已取消 Nikki 代理接管`,
          data: result,
        }, { headers: CORS_HEADERS });
      }
      const result = await setNikkiAccessMode(action.mode);
      const modeLabel = result.mode === 'all'
        ? '已切换为全部接管（绕过 IP 除外）'
        : result.mode === 'none'
          ? '已切换为默认模式，白名单已保留。分配到 Nikki 的流量按规则分流。'
          : '已切换为按白名单设备接管';
      return SUCCESS({
        message: modeLabel,
        data: result,
      }, { headers: CORS_HEADERS });
    }
    if (action.service === 'adguard') {
      const durationMs = action.enabled ? undefined : action.durationMs;
      await createAdGuardClientFromEnv().setProtection(action.enabled, durationMs);
      invalidateNetDashCache(NETDASH_CACHE_KEYS.adguard, NETDASH_CACHE_KEYS.aggregate);
      return SUCCESS({
        message: action.enabled
          ? '已恢复 AdGuard DNS 拦截'
          : durationMs
            ? `已暂停 AdGuard DNS 拦截 ${Math.round(durationMs / 60000)} 分钟`
            : '已暂停 AdGuard DNS 拦截',
      }, { headers: CORS_HEADERS });
    }
    await renameNetDashDevice(action.deviceKey, action.name);
    invalidateNetDashCache(NETDASH_CACHE_KEYS.aggregate, NETDASH_CACHE_KEYS.nikki, NETDASH_CACHE_KEYS.openwrt);
    return SUCCESS({
      message: `设备名称已更新为 ${action.name}`,
    }, { headers: CORS_HEADERS });
  } catch (error) {
    console.error('执行 NetDash 快捷操作失败:', error);
    const message = error instanceof Error ? error.message : '执行网络操作失败';
    return ERROR({ message }, { status: 502, headers: CORS_HEADERS });
  }
};

export const OPTIONS = async (): Promise<Response> => {
  return handleCORS();
};
