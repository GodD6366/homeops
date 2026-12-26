import { handleCORS } from '@/app/api/cors-handler';
import { apiError, apiSuccess } from '@/app/server/api-response';
import { resolveScopedCapabilityAuth } from '@/app/server/capabilities/auth.server';
import { getRepositories } from '@/app/server/repositories';
import { ADMIN_CORS_HEADERS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/** DELETE /api/v1/admin/security/tokens/:id —— 吊销 Token。 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await resolveScopedCapabilityAuth(request.headers, 'admin:tokens');
  if (!guard.ok) return apiError(guard.status, guard.message, null, { headers: ADMIN_CORS_HEADERS });

  const { id } = await params;
  const tokenId = Number(id);
  if (!Number.isInteger(tokenId) || tokenId <= 0) {
    return apiError(400, 'Token ID 无效', null, { headers: ADMIN_CORS_HEADERS });
  }
  const revoked = await getRepositories().apiToken.revoke(tokenId);
  if (!revoked) return apiError(404, 'Token 不存在或已吊销', null, { headers: ADMIN_CORS_HEADERS });
  return apiSuccess({ revoked: true }, { headers: ADMIN_CORS_HEADERS });
}

export function OPTIONS(): Response {
  return handleCORS();
}
