import { testAIConnection } from '@/app/server/ai-client.server';
import { SUCCESS } from '@/app/utils';

export const dynamic = 'force-dynamic';

/** POST /api/ai-config/test —— 用当前配置测试 AI 连接。 */
export async function POST() {
  const result = await testAIConnection();
  return SUCCESS(result, { status: result.ok ? 200 : 400 });
}
