import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { requireNetDashSession } from '@/app/server/auth/netdash-guard.server';
import { requireFeatureEnabled } from '@/app/server/features/gating.server';
import { smartHomeDashboard } from '@/app/server/smart-home/dashboard';
import { readPlanNetwork, readSurveyPhoto } from '@/app/server/smart-home/floorplan';
import { sendSceneCommand } from '@/app/server/smart-home/floorplan-control';
import { floorplanStream } from '@/app/server/smart-home/floorplan-stream';
import { hasHomeSettings, isDemoHome } from '@/app/server/smart-home/private-site';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/**
 * @swagger
 * /api/smart-home:
 *   get:
 *     summary: 查询家庭设备、环境用电历史和维护待办
 *     description: 户型页使用 view=floorplan 和 text/event-stream 接收灯具、窗帘和空调状态。view=network 获取节点和已接入终端的脱敏明细、频段与户型关联。view=survey&frame=照片标识 返回该户型的施工照片（WebP）。
 *     tags: [Smart Home]
 */
export async function GET(request: Request) {
  try {
    const ctx = await getSessionAuthContext(request.headers);
    if (!ctx.isOwner || !ctx.authenticated) {
      return ERROR(
        { message: '需要所有者登录' },
        { status: ctx.authenticated ? 403 : 401, headers: HEADERS },
      );
    }
    const disabled = await requireFeatureEnabled('smartHome', { headers: HEADERS });
    if (disabled) return disabled;
    const params = new URL(request.url).searchParams;
    const view = params.get('view');
    if (view === 'survey') {
      const photo = await readSurveyPhoto(params.get('frame') ?? '');
      if (!photo) return ERROR({ message: '未找到施工照片' }, { status: 404, headers: HEADERS });
      return new Response(photo, { headers: { ...HEADERS, 'Content-Type': 'image/webp', 'Cross-Origin-Resource-Policy': 'same-origin' } });
    }
    if (view === 'network') {
      const guard = await requireNetDashSession(request.headers);
      if (!guard.ok) return guard.response;
      await applyAppConfigEnvOverrides();
      return SUCCESS(await readPlanNetwork(), { headers: HEADERS });
    }
    if (!hasHomeSettings()) {
      return ERROR(
        { message: '请先导入 Home Assistant 配置。' },
        { status: 503, headers: HEADERS },
      );
    }
    if (view === 'floorplan' &&
        request.headers.get('accept')?.includes('text/event-stream')) {
      if (isDemoHome()) return new Response(null, { status: 204, headers: HEADERS });
      return await floorplanStream(request.signal, HEADERS);
    }
    return SUCCESS(await smartHomeDashboard(), { headers: HEADERS });
  } catch {
    console.error('[smart-home] 家庭状态读取失败');
    return ERROR(
      { message: '无法连接 Home Assistant，请检查地址、授权与网络。' },
      { status: 502, headers: HEADERS },
    );
  }
}
export function OPTIONS() {
  return handleCORS();
}

/**
 * @swagger
 * /api/smart-home:
 *   post:
 *     summary: 所有者在户型内操作已绑定的家电通道
 *     tags: [Smart Home]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [id, command]
 *             properties:
 *               id: { type: string }
 *               channel: { type: string, default: main, description: 户型绑定的通道名 }
 *               command: { type: object }
 */
export async function POST(request: Request) {
  try {
    const ctx = await getSessionAuthContext(request.headers);
    if (!ctx.authenticated || !ctx.isOwner) {
      return ERROR({ message: '需要所有者登录' }, { status: ctx.authenticated ? 403 : 401, headers: HEADERS });
    }
    const disabled = await requireFeatureEnabled('smartHome', { headers: HEADERS });
    if (disabled) return disabled;
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host') ||
        (site && site !== 'same-origin') || request.headers.get('x-homeops-view') !== 'floorplan' ||
        request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return ERROR({ message: '仅支持在本站户型图内操作' }, { status: 403, headers: HEADERS });
    }
    const result = await sendSceneCommand(await request.json().catch(() => null));
    if (result.status !== 200) {
      return ERROR({ message: result.message }, { status: result.status, headers: HEADERS });
    }
    return SUCCESS({ message: result.message }, { headers: HEADERS });
  } catch {
    console.error('[smart-home] 户型操作未获确认');
    return ERROR({ message: '未收到操作确认，请核对设备状态' }, { status: 502, headers: HEADERS });
  }
}
