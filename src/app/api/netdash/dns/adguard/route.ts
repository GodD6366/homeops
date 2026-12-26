import { NextRequest } from 'next/server';
import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  addAdGuardClient,
  addAdGuardFilter,
  ADGUARD_QUERYLOG_STATUSES,
  adGuardAddFilterInputSchema,
  adGuardClientPayloadSchema,
  adGuardDnsConfigInputSchema,
  adGuardFilteringConfigInputSchema,
  adGuardProtectionInputSchema,
  adGuardRemoveFilterInputSchema,
  adGuardTestUpstreamsInputSchema,
  adGuardUpdateFilterInputSchema,
  adGuardUserRulesInputSchema,
  appendAdGuardUserRule,
  checkAdGuardHost,
  clearAdGuardCache,
  deleteAdGuardClient,
  getAdGuardSettingsSnapshot,
  queryAdGuardLog,
  refreshAdGuardFilters,
  removeAdGuardFilter,
  setAdGuardProtection,
  setAdGuardUserRules,
  testAdGuardUpstreams,
  updateAdGuardClient,
  updateAdGuardDnsConfig,
  updateAdGuardFilteringConfig,
  updateAdGuardFilter,
} from '@/app/server/netdash-adguard-admin.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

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

const postActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set-protection'),
    enabled: adGuardProtectionInputSchema.shape.enabled,
    durationMs: adGuardProtectionInputSchema.shape.durationMs,
  }),
  z.object({
    action: z.literal('test-upstreams'),
    upstreamDns: adGuardTestUpstreamsInputSchema.shape.upstreamDns,
    bootstrapDns: adGuardTestUpstreamsInputSchema.shape.bootstrapDns,
    fallbackDns: adGuardTestUpstreamsInputSchema.shape.fallbackDns,
  }),
  z.object({
    action: z.literal('update-dns-config'),
    config: adGuardDnsConfigInputSchema,
  }),
  z.object({
    action: z.literal('clear-cache'),
  }),
  z.object({
    action: z.literal('update-filtering-config'),
    enabled: adGuardFilteringConfigInputSchema.shape.enabled,
    interval: adGuardFilteringConfigInputSchema.shape.interval,
  }),
  z.object({
    action: z.literal('add-filter'),
    name: adGuardAddFilterInputSchema.shape.name,
    url: adGuardAddFilterInputSchema.shape.url,
    whitelist: adGuardAddFilterInputSchema.shape.whitelist,
  }),
  z.object({
    action: z.literal('update-filter'),
    targetUrl: adGuardUpdateFilterInputSchema.shape.targetUrl,
    whitelist: adGuardUpdateFilterInputSchema.shape.whitelist,
    name: adGuardUpdateFilterInputSchema.shape.name,
    url: adGuardUpdateFilterInputSchema.shape.url,
    enabled: adGuardUpdateFilterInputSchema.shape.enabled,
  }),
  z.object({
    action: z.literal('remove-filter'),
    url: adGuardRemoveFilterInputSchema.shape.url,
    whitelist: adGuardRemoveFilterInputSchema.shape.whitelist,
  }),
  z.object({
    action: z.literal('refresh-filters'),
    whitelist: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('set-user-rules'),
    rules: adGuardUserRulesInputSchema.shape.rules,
  }),
  z.object({
    action: z.literal('append-user-rule'),
    rule: z.string().trim().min(1, '规则不能为空').max(512),
  }),
  z.object({
    action: z.literal('add-client'),
    client: adGuardClientPayloadSchema,
  }),
  z.object({
    action: z.literal('update-client'),
    originalName: z.string().trim().min(1).max(80),
    client: adGuardClientPayloadSchema,
  }),
  z.object({
    action: z.literal('delete-client'),
    name: z.string().trim().min(1).max(80),
  }),
]);

function firstZodMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue?.message || '请检查输入参数格式';
}

/**
 * AdGuard Home 统一管理读接口（设置快照 / 查询日志 / 域名规则检查）
 * @swagger
 * /api/netdash/dns/adguard:
 *   get:
 *     summary: 读取 AdGuard Home 完整配置、查询日志或域名过滤命中结果
 *     tags: [NetDash]
 */
export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可查看 AdGuard Home 设置' }, { status: 403, headers: HEADERS });
  }

  try {
    await applyAppConfigEnvOverrides();
    const { searchParams } = new URL(request.url);
    const view = searchParams.get('view') ?? 'settings';

    if (view === 'querylog') {
      const statusRaw = searchParams.get('responseStatus') ?? 'all';
      const responseStatus = (ADGUARD_QUERYLOG_STATUSES as readonly string[]).includes(statusRaw)
        ? (statusRaw as (typeof ADGUARD_QUERYLOG_STATUSES)[number])
        : 'all';
      const limitRaw = Number(searchParams.get('limit') ?? '50');
      const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.round(limitRaw))) : 50;
      const page = await queryAdGuardLog({
        search: searchParams.get('search') ?? '',
        responseStatus,
        limit,
        olderThan: searchParams.get('olderThan') ?? undefined,
      });
      return SUCCESS(page, { headers: HEADERS });
    }

    if (view === 'check-host') {
      const name = searchParams.get('name') ?? '';
      const checked = await checkAdGuardHost(name);
      return SUCCESS(checked, { headers: HEADERS });
    }

    const snapshot = await getAdGuardSettingsSnapshot();
    return SUCCESS(snapshot, { headers: HEADERS });
  } catch (error) {
    console.error('读取 AdGuard Home 管理数据失败:', error);
    const message = error instanceof Error ? error.message : '读取 AdGuard Home 配置失败';
    return ERROR({ message }, { status: 502, headers: HEADERS });
  }
};

/**
 * AdGuard Home 统一管理写接口（保护开关 / 上游测试与配置 / 过滤订阅 / 自定义规则 / 客户端）
 * @swagger
 * /api/netdash/dns/adguard:
 *   post:
 *     summary: 更新 AdGuard Home 配置、订阅、自定义规则或客户端
 *     tags: [NetDash]
 */
export const POST = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可修改 AdGuard Home 配置' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '仅允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 application/json' }, { status: 415, headers: HEADERS });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return ERROR({ message: '请求内容不是有效 JSON' }, { status: 400, headers: HEADERS });
  }

  const parsed = postActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return ERROR({ message: firstZodMessage(parsed.error) }, { status: 400, headers: HEADERS });
  }

  try {
    await applyAppConfigEnvOverrides();
    const payload = parsed.data;

    switch (payload.action) {
      case 'set-protection': {
        const result = await setAdGuardProtection({
          enabled: payload.enabled,
          durationMs: payload.durationMs,
        });
        return SUCCESS({
          message: payload.enabled
            ? '已开启 AdGuard Home DNS 拦截保护'
            : payload.durationMs
              ? `已暂停 AdGuard Home DNS 拦截 ${Math.round(payload.durationMs / 60_000)} 分钟`
              : '已暂停 AdGuard Home DNS 拦截保护',
          ...result,
        }, { headers: HEADERS });
      }
      case 'test-upstreams': {
        const result = await testAdGuardUpstreams({
          upstreamDns: payload.upstreamDns,
          bootstrapDns: payload.bootstrapDns,
          fallbackDns: payload.fallbackDns,
        });
        return SUCCESS(result, { headers: HEADERS });
      }
      case 'update-dns-config': {
        const result = await updateAdGuardDnsConfig(payload.config);
        return SUCCESS({
          message: 'AdGuard Home 上游与缓存配置已保存并通过回读核验',
          ...result,
        }, { headers: HEADERS });
      }
      case 'clear-cache': {
        await clearAdGuardCache();
        return SUCCESS({ message: 'AdGuard Home DNS 缓存已清空', cleared: true }, { headers: HEADERS });
      }
      case 'update-filtering-config': {
        const result = await updateAdGuardFilteringConfig({
          enabled: payload.enabled,
          interval: payload.interval,
        });
        return SUCCESS({
          message: '过滤总开关与自动更新周期已保存',
          ...result,
        }, { headers: HEADERS });
      }
      case 'add-filter': {
        const result = await addAdGuardFilter({
          name: payload.name,
          url: payload.url,
          whitelist: payload.whitelist,
        });
        return SUCCESS({
          message: `已添加${payload.whitelist ? '白名单' : '拦截'}订阅「${payload.name}」`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'update-filter': {
        const result = await updateAdGuardFilter({
          targetUrl: payload.targetUrl,
          whitelist: payload.whitelist,
          name: payload.name,
          url: payload.url,
          enabled: payload.enabled,
        });
        return SUCCESS({
          message: `已更新订阅「${payload.name}」`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'remove-filter': {
        const result = await removeAdGuardFilter({
          url: payload.url,
          whitelist: payload.whitelist,
        });
        return SUCCESS({
          message: `已删除订阅「${result.removed?.name ?? payload.url}」`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'refresh-filters': {
        const result = await refreshAdGuardFilters(payload.whitelist);
        return SUCCESS({
          message: result.updated > 0
            ? `已刷新${payload.whitelist ? '白名单' : '拦截'}订阅，更新 ${result.updated} 个列表`
            : `${payload.whitelist ? '白名单' : '拦截'}订阅已是最新`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'set-user-rules': {
        const result = await setAdGuardUserRules({ rules: payload.rules });
        return SUCCESS({
          message: `已保存 ${result.filtering.userRules.length} 条自定义规则`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'append-user-rule': {
        const result = await appendAdGuardUserRule(payload.rule);
        return SUCCESS({
          message: result.added ? `已追加规则 ${payload.rule}` : `规则 ${payload.rule} 已存在，无需重复添加`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'add-client': {
        const result = await addAdGuardClient(payload.client);
        return SUCCESS({
          message: `已新增客户端「${payload.client.name}」`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'update-client': {
        const result = await updateAdGuardClient(payload.originalName, payload.client);
        return SUCCESS({
          message: `已更新客户端「${payload.client.name}」`,
          ...result,
        }, { headers: HEADERS });
      }
      case 'delete-client': {
        const result = await deleteAdGuardClient(payload.name);
        return SUCCESS({
          message: `已删除客户端「${payload.name}」`,
          ...result,
        }, { headers: HEADERS });
      }
    }
  } catch (error) {
    console.error('执行 AdGuard Home 管理操作失败:', error);
    const message = error instanceof Error ? error.message : '执行 AdGuard Home 操作失败';
    return ERROR({ message }, { status: 502, headers: HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
