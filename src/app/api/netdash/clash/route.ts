import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { checkPermission } from '@/app/server/auth/guard.server';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  addNikkiCustomRule,
  clashActionSchema,
  deleteNikkiCustomRule,
  deleteNikkiSubscription,
  getClashOverview,
  healthcheckClashProxyProvider,
  reloadClashConfig,
  saveNikkiSubscription,
  selectClashProxy,
  setClashLogLevel,
  setClashMode,
  switchNikkiProfile,
  testClashGroupDelay,
  testClashProxyDelay,
  toggleNikkiCustomRule,
  unpinClashGroup,
  updateClashProxyProvider,
  updateClashRuleProvider,
  updateNikkiSubscription,
  validateClashConfig,
} from '@/app/server/netdash-clash.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

const READ_ONLY_ACTIONS = new Set([
  'test-proxy-delay',
  'test-group-delay',
  'healthcheck-proxy-provider',
  'validate-config',
]);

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

/**
 * Nikki / Mihomo / Clash 管控总览接口
 * @swagger
 * /api/netdash/clash:
 *   get:
 *     summary: 读取 Nikki/Mihomo 运行模式、策略组、节点、订阅、规则提供者与 UCI 自定义规则
 *     tags: [NetDash]
 */
export const GET = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可查看 Clash / Nikki 管控配置' }, { status: 403, headers: HEADERS });
  }

  try {
    await applyAppConfigEnvOverrides();
    const canWrite = guard.ctx.isOwner || checkPermission(guard.ctx, 'netdash:write').ok;
    const snapshot = await getClashOverview(canWrite);
    return SUCCESS(snapshot, { headers: HEADERS });
  } catch (error) {
    console.error('读取 Nikki/Mihomo 管控概览失败:', error);
    const message = error instanceof Error ? error.message : '读取 Clash / Nikki 状态失败';
    return ERROR({ message }, { status: 502, headers: HEADERS });
  }
};

/**
 * Nikki / Mihomo / Clash 管控操作接口
 * @swagger
 * /api/netdash/clash:
 *   post:
 *     summary: 执行节点切换、运行模式切换、代理测速、订阅更新/编辑、配置切换、配置预检与重载
 *     tags: [NetDash]
 */
export const POST = async (request: NextRequest): Promise<Response> => {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;

  if (guard.ctx.principal === 'session') {
    if (!guard.ctx.isOwner) {
      return ERROR({ message: '仅管理员可执行 Clash / Nikki 管控操作' }, { status: 403, headers: HEADERS });
    }
    if (!isSameOrigin(request)) {
      return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
    }
  }

  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 application/json' }, { status: 415, headers: HEADERS });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return ERROR({ message: '请求内容不是有效的 JSON' }, { status: 400, headers: HEADERS });
  }

  const parsed = clashActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue?.path.includes('confirm')
      ? '该变更操作需要显式确认（confirm: true）'
      : firstIssue?.message || '操作参数校验未通过';
    return ERROR({ message: detail }, { status: 400, headers: HEADERS });
  }

  const input = parsed.data;
  if (!READ_ONLY_ACTIONS.has(input.action)) {
    const writeDecision = checkPermission(guard.ctx, 'netdash:write');
    if (!writeDecision.ok) {
      return ERROR({ message: writeDecision.message }, { status: writeDecision.status, headers: HEADERS });
    }
  }

  try {
    await applyAppConfigEnvOverrides();

    switch (input.action) {
      case 'select-proxy': {
        const result = await selectClashProxy({ group: input.group, proxy: input.proxy });
        return SUCCESS({
          message: `策略组「${result.group}」已切换至「${result.current}」`,
          result,
        }, { headers: HEADERS });
      }
      case 'unpin-group': {
        const result = await unpinClashGroup(input.group);
        return SUCCESS({
          message: `策略组「${result.group}」已恢复自动择优（当前：${result.current || '自动'}）`,
          result,
        }, { headers: HEADERS });
      }
      case 'set-mode': {
        const result = await setClashMode({ mode: input.mode, persistToUci: input.persistToUci });
        const modeText = result.mode === 'rule' ? '规则分流' : result.mode === 'global' ? '全局代理' : '全部直连';
        return SUCCESS({
          message: result.warning
            ? `已切换为${modeText}（${result.warning}）`
            : result.uciPersisted
              ? `已切换运行模式为${modeText}并持久化到 Nikki 配置`
              : `已临时切换运行模式为${modeText}`,
          result,
        }, { headers: HEADERS });
      }
      case 'set-log-level': {
        const result = await setClashLogLevel({ logLevel: input.logLevel, persistToUci: input.persistToUci });
        return SUCCESS({
          message: result.warning
            ? `日志级别已改为 ${result.logLevel}（${result.warning}）`
            : `日志级别已改为 ${result.logLevel}`,
          result,
        }, { headers: HEADERS });
      }
      case 'test-proxy-delay': {
        const result = await testClashProxyDelay({
          name: input.name,
          url: input.url,
          timeoutMs: input.timeoutMs,
        });
        return SUCCESS({
          message: result.reachable
            ? `节点「${result.name}」延迟 ${result.delay} ms`
            : `节点「${result.name}」不可达：${result.error ?? '超时'}`,
          result,
        }, { headers: HEADERS });
      }
      case 'test-group-delay': {
        const result = await testClashGroupDelay({
          group: input.group,
          url: input.url,
          timeoutMs: input.timeoutMs,
        });
        const fastestHint = result.fastest ? `，最快 ${result.fastest.name} (${result.fastest.delay} ms)` : '';
        return SUCCESS({
          message: `策略组「${result.group}」测速完成：${result.reachableCount}/${result.testedCount} 可达${fastestHint}`,
          result,
        }, { headers: HEADERS });
      }
      case 'update-proxy-provider': {
        const result = await updateClashProxyProvider({ name: input.name, healthcheck: input.healthcheck });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'healthcheck-proxy-provider': {
        const result = await healthcheckClashProxyProvider(input.name);
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'update-rule-provider': {
        const result = await updateClashRuleProvider(input.name);
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'update-subscription': {
        const result = await updateNikkiSubscription({
          sectionId: input.sectionId,
          reloadAfter: input.reloadAfter,
        });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'save-subscription': {
        const result = await saveNikkiSubscription({
          sectionId: input.sectionId,
          name: input.name,
          url: input.url,
          infoUrl: input.infoUrl,
          userAgent: input.userAgent,
          prefer: input.prefer,
        });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'delete-subscription': {
        const result = await deleteNikkiSubscription(input.sectionId);
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'switch-profile': {
        const result = await switchNikkiProfile(input.profile);
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'validate-config': {
        const result = await validateClashConfig();
        return SUCCESS({ message: result.summary, result }, { headers: HEADERS });
      }
      case 'reload-config': {
        const result = await reloadClashConfig({
          strategy: input.strategy,
          validateFirst: input.validateFirst,
        });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'add-uci-rule': {
        const result = await addNikkiCustomRule({
          type: input.type,
          matcher: input.matcher,
          node: input.node,
          noResolve: input.noResolve,
          enabled: input.enabled,
          reloadAfter: input.reloadAfter,
        });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'toggle-uci-rule': {
        const result = await toggleNikkiCustomRule({
          id: input.id,
          enabled: input.enabled,
          reloadAfter: input.reloadAfter,
        });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
      case 'delete-uci-rule': {
        const result = await deleteNikkiCustomRule({
          id: input.id,
          reloadAfter: input.reloadAfter,
        });
        return SUCCESS({ message: result.message, result }, { headers: HEADERS });
      }
    }
  } catch (error) {
    console.error('执行 Nikki/Mihomo 管控操作失败:', error);
    const message = error instanceof Error ? error.message : '操作执行失败';
    const isClientValidation = /格式无效|不存在|不支持|不允许|不在当前|未找到|必须填写|不能为空|托管|正在生效/.test(message);
    return ERROR({ message }, { status: isClientValidation ? 400 : 502, headers: HEADERS });
  }
};

export function OPTIONS() {
  return handleCORS();
}
