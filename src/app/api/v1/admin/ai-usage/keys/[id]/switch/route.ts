import { handleCORS } from '@/app/api/cors-handler';
import { switchAiUsageKey } from '@/app/server/ai-usage-management.server';
import { managementApi, parseManagementKeyId, switchInput } from '@/app/server/ai-usage-management-api.server';

/** POST /api/v1/admin/ai-usage/keys/:id/switch — 先关闭自动借车，再切换上游分组，保留重置回车。 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return managementApi(request, async () => {
    const id = parseManagementKeyId((await params).id);
    const body = switchInput.parse(await request.json());
    await switchAiUsageKey(id, body.sourceId, body.targetGroupId, body.expectedHomeGroupId);
    return { message: body.expectedHomeGroupId !== undefined ? '已确认回到自己的车，自动借车已关闭' : '手动操作已完成，自动借车已关闭；借车状态下仍会在原车周额度重置后自动回车' };
  });
}
export function OPTIONS() { return handleCORS(); }
