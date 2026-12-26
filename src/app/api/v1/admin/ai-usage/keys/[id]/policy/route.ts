import { handleCORS } from '@/app/api/cors-handler';
import { updateAiUsageKeyPolicy } from '@/app/server/ai-usage-management.server';
import { managementApi, parseManagementKeyId, policyInput } from '@/app/server/ai-usage-management-api.server';

/** PUT /api/v1/admin/ai-usage/keys/:id/policy — 逐 Key 原车和自动模式。 */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return managementApi(request, async () => {
    const id = parseManagementKeyId((await params).id);
    const body = policyInput.parse(await request.json());
    return await updateAiUsageKeyPolicy(id, body.sourceId, body.enabled, body.homeGroupId);
  });
}
export function OPTIONS() { return handleCORS(); }
