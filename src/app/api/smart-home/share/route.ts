import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { getSessionAuthContext } from '@/app/server/auth/guard.server';
import { requireFeatureEnabled } from '@/app/server/features/gating.server';
import { readHomePlan } from '@/app/server/smart-home/floorplan';
import { currentShare, setShareLive, startShare, stopShare } from '@/app/server/smart-home/floorplan-share';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };
const requestSchema = z.strictObject({ days: z.literal([1, 7, 30]), live: z.boolean().default(false) });
const updateSchema = z.strictObject({ token: z.string().length(43), live: z.boolean() });

async function manage(request: Request) {
  try {
    const ctx = await getSessionAuthContext(request.headers);
    if (!ctx.authenticated || !ctx.isOwner) {
      return ERROR({ message: '需要所有者登录' }, { status: ctx.authenticated ? 403 : 401, headers: HEADERS });
    }
    const disabled = await requireFeatureEnabled('smartHome', { headers: HEADERS });
    if (disabled) return disabled;
    if (request.method === 'GET' || request.method === 'HEAD') {
      return SUCCESS(await currentShare(), { headers: HEADERS });
    }
    const origin = request.headers.get('origin');
    const site = request.headers.get('sec-fetch-site');
    if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.headers.get('host') ||
        (site && site !== 'same-origin') || request.headers.get('x-homeops-view') !== 'floorplan') {
      return ERROR({ message: '仅支持在本站户型图内管理分享' }, { status: 403, headers: HEADERS });
    }
    if (request.method === 'DELETE') {
      await stopShare();
      return SUCCESS(null, { headers: HEADERS });
    }
    if (request.method === 'PUT') {
      const input = updateSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return ERROR({ message: '分享设置无效' }, { status: 400, headers: HEADERS });
      const share = await setShareLive(input.data.token, input.data.live);
      if (!share) return ERROR({ message: '分享链接已变更，请重新打开面板' }, { status: 409, headers: HEADERS });
      return SUCCESS(share, { headers: HEADERS });
    }
    const input = requestSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) return ERROR({ message: '请选择有效期' }, { status: 400, headers: HEADERS });
    if (!await readHomePlan()) return ERROR({ message: '未找到户型图' }, { status: 404, headers: HEADERS });
    return SUCCESS(await startShare(input.data.days, input.data.live), { headers: HEADERS });
  } catch {
    console.error('[smart-home] 户型分享管理失败');
    return ERROR({ message: '暂时无法管理分享，请稍后重试' }, { status: 500, headers: HEADERS });
  }
}

/**
 * @swagger
 * /api/smart-home/share:
 *   get:
 *     summary: 所有者查看当前户型分享链接
 *     tags: [Smart Home]
 *   post:
 *     summary: 所有者创建只读链接，已有链接则沿用
 *     tags: [Smart Home]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [days]
 *             properties:
 *               days: { type: integer, enum: [1, 7, 30] }
 *               live: { type: boolean, default: false, description: 允许展示设备实时动效 }
 *   put:
 *     summary: 所有者为当前只读链接开启或关闭实时动效
 *     tags: [Smart Home]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token, live]
 *             properties:
 *               token: { type: string }
 *               live: { type: boolean }
 *   delete:
 *     summary: 所有者停止分享
 *     tags: [Smart Home]
 */
export { manage as GET, manage as POST, manage as PUT, manage as DELETE };

export function OPTIONS() {
  return handleCORS();
}
