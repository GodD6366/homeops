import { NextRequest } from 'next/server';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { createAdGuardClientFromEnv } from '@/app/server/netdash-adguard.server';
import { getNetDashSwrCachedResult, NETDASH_CACHE_KEYS } from '@/app/server/netdash-cache.server';
import { SUCCESS, ERROR, CORS_HEADERS } from '@/app/utils';
import { handleCORS } from '../../cors-handler';

export const GET = async (request: NextRequest) => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    await applyAppConfigEnvOverrides();
    const result = await getNetDashSwrCachedResult(NETDASH_CACHE_KEYS.adguard, 60_000, 180_000, async () => {
      try {
        const data = await createAdGuardClientFromEnv().getDashboard();
        return { ok: true, data, error: null as string | null };
      } catch (err) {
        return { ok: false, data: null, error: err instanceof Error ? err.message : 'AdGuard 请求失败' };
      }
    });
    if (!result.ok || !result.data) {
      return ERROR(result.error ?? 'AdGuard 请求失败', { headers: CORS_HEADERS });
    }
    return SUCCESS(result.data, { headers: CORS_HEADERS });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AdGuard 请求失败';
    return ERROR(message, { headers: CORS_HEADERS });
  }
};

export const OPTIONS = async (): Promise<Response> => {
  return handleCORS();
};
