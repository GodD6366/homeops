import { getDatabase } from '@/app/server/database';
import { apiError, apiSuccess } from '@/app/server/api-response';

export const dynamic = 'force-dynamic';

/** 就绪探针：数据库可查询即返回 200，否则 503。 */
export async function GET() {
  try {
    await getDatabase().appConfig.count();
    return apiSuccess({ status: 'ready' });
  } catch (error) {
    console.error('就绪探针失败:', error);
    return apiError(503, '数据库不可用');
  }
}
