import { handleCORS } from '@/app/api/cors-handler';
import { getAiUsageManagement } from '@/app/server/ai-usage-management.server';
import { managementApi } from '@/app/server/ai-usage-management-api.server';

export const dynamic = 'force-dynamic';
/** GET /api/v1/admin/ai-usage/keys — Key、车辆及自动换车策略（admin:settings）。 */
export async function GET(request: Request) {
  return managementApi(request, getAiUsageManagement);
}
export function OPTIONS() { return handleCORS(); }
