import { createHash } from 'node:crypto';

import { handleCORS } from '@/app/api/cors-handler';
import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { isFeatureActive } from '@/app/server/features/gating.server';
import { readHomePlan, readPlanNetwork, readSurveyPhoto } from '@/app/server/smart-home/floorplan';
import { verifyShare, visitorNetwork, visitorPlan } from '@/app/server/smart-home/floorplan-share';
import { smartHomeDashboard } from '@/app/server/smart-home/dashboard';
import { isDemoHome } from '@/app/server/smart-home/private-site';
import { readVisitorEffects, visitorEffects, visitorReadings } from '@/app/server/smart-home/visitor-effects';
import { ERROR, PUBLIC_CORS_HEADERS, SUCCESS } from '@/app/utils';

const HEADERS = {
  ...PUBLIC_CORS_HEADERS, 'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive',
};

/**
 * @swagger
 * /api/public/floorplan:
 *   get:
 *     summary: 按签发范围查看三维模型、网络节点、施工照片和实时读数或校验链接有效性
 *     tags: [Smart Home]
 *     parameters:
 *       - { name: Authorization, in: header, required: true, schema: { type: string }, description: 'Floorplan 加空格和分享凭证' }
 *       - { name: check, in: query, schema: { type: string, enum: ['1'] } }
 *       - { name: revision, in: query, schema: { type: string }, description: 已加载的模型版本，相同时只返回状态 }
 *       - { name: view, in: query, schema: { type: string, enum: [scene, network, survey] } }
 *       - { name: frame, in: query, schema: { type: string }, description: 线路关联的施工照片编号 }
 */
export async function GET(request: Request) {
  try {
    const share = await verifyShare(request.headers.get('authorization'));
    if (!share || !await isFeatureActive('smartHome')) {
      return ERROR({ message: '分享链接无效或已过期' }, { status: 404, headers: HEADERS });
    }
    const params = new URL(request.url).searchParams;
    const view = params.get('view');
    if (view === 'survey') {
      const photo = await readSurveyPhoto(params.get('frame') ?? '');
      if (!photo) return ERROR({ message: '未找到施工照片' }, { status: 404, headers: HEADERS });
      return new Response(photo, { headers: { ...HEADERS, 'Content-Type': 'image/webp', 'X-Content-Type-Options': 'nosniff' } });
    }
    const hasNetwork = await isFeatureActive('netdash');
    if (!share.live && params.get('check') === '1') return SUCCESS({ ...share, hasNetwork }, { headers: HEADERS });
    const plan = await readHomePlan();
    if (!plan) return ERROR({ message: '户型图暂不可用' }, { status: 503, headers: HEADERS });
    if (view === 'network') {
      if (!hasNetwork) return ERROR({ message: '网络图层未启用' }, { status: 403, headers: HEADERS });
      if (share.live) await applyAppConfigEnvOverrides();
      const nodes = visitorNetwork(plan, await readPlanNetwork(share.live));
      return SUCCESS(nodes, { headers: HEADERS });
    }
    const model = visitorPlan(plan);
    // 仅用公开几何生成版本号。模型顺序变化时必须同时换图和动效编号。
    const revision = createHash('sha256').update(JSON.stringify(model)).digest('base64url');
    const demo = share.live && isDemoHome() ? (await smartHomeDashboard()).entities : null;
    const frame = demo ? {
      effects: visitorEffects(plan, new Map(demo.map(e => [e.id, e]))),
      readings: visitorReadings(plan, new Map(demo.map(e => [e.id, e])), new Map(demo.map(e => [e.id, e.deviceId]))),
    } : share.live ? readVisitorEffects(plan) : null;
    return SUCCESS({
      ...share, hasNetwork, revision, plan: params.get('revision') === revision ? undefined : model,
      // 已打开的旧版查看器只识别 effects，刷新后使用同一套设备面板。
      ...(view === 'scene' ? { readings: frame?.readings ?? null } : { effects: frame?.effects ?? null }),
    }, { headers: HEADERS });
  } catch {
    console.error('[smart-home] 只读户型图加载失败');
    return ERROR({ message: '暂时无法查看户型图' }, { status: 500, headers: HEADERS });
  }
}

export function OPTIONS() {
  const response = handleCORS();
  for (const [key, value] of Object.entries(HEADERS)) response.headers.set(key, value);
  return response;
}
