import { apiSuccess } from '@/app/server/api-response';

/** 存活探针：进程活着即返回 200。 */
export function GET() {
  return apiSuccess({ status: 'ok' });
}
