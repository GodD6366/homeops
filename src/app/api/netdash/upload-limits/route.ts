import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashSession } from '@/app/server/auth/netdash-guard.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';
import { handleUploadLimits } from '@/app/server/netdash-upload-limits.server';

async function handle(request: Request) {
  try {
    const guard = await requireNetDashSession(request.headers);
    if (!guard.ok) return guard.response;
    const session = guard.ctx;
    return await handleUploadLimits(request, session, (rpc) => executeOpenWrtUbus((call) => call(rpc)));
  } catch {
    return Response.json({ error: '管理员会话校验失败' }, { status: 500 });
  }
}

export { handle as GET, handle as POST };

export function OPTIONS() {
  return handleCORS();
}
