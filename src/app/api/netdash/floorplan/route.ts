import type { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashSession } from '@/app/server/auth/netdash-guard.server';
import { validateWriteOrigin } from '@/app/server/auth/write-origin.server';
import { deleteFloorplan, floorplanSchema, readFloorplan, saveFloorplan } from '@/app/server/netdash-floorplan.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

const headers = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

/** 仅供网页 OWNER 会话使用。户型不加入机器可调用的能力目录。 */
async function handle(request: NextRequest) {
  try {
    const access = await requireNetDashSession(request.headers);
    if (!access.ok) return access.response;
    if (!access.ctx.isOwner) return ERROR({ message: '仅管理员可访问' }, { status: 403, headers });
    if (request.method === 'GET') return SUCCESS(await readFloorplan(), { headers });
    const denied = validateWriteOrigin(request);
    if (denied) return denied;
    if (request.method === 'DELETE') {
      await deleteFloorplan();
    } else {
      const limit = 1024 * 1024;
      if (Number(request.headers.get('content-length')) > limit) {
        return ERROR({ message: '户型超过 1 MiB' }, { status: 413, headers });
      }
      const text = await request.text();
      if (Buffer.byteLength(text) > limit) return ERROR({ message: '户型超过 1 MiB' }, { status: 413, headers });
      const input = floorplanSchema.safeParse(JSON.parse(text));
      if (!input.success) return ERROR({ message: '户型格式错误' }, { status: 400, headers });
      await saveFloorplan(input.data);
    }
    return SUCCESS({}, { headers });
  } catch (error) {
    if (error instanceof SyntaxError) return ERROR({ message: 'JSON 格式错误' }, { status: 400, headers });
    return ERROR({ message: '户型操作失败，请检查数据库及加密配置' }, { status: 500, headers });
  }
}

export { handle as GET, handle as PUT, handle as DELETE };
export function OPTIONS() { return handleCORS(); }
