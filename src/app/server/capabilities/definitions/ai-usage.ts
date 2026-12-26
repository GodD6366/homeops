import { z } from 'zod';

import { getAiUsageDashboard, testAiUsageConnection } from '@/app/server/ai-usage.server';
import { getAiUsageAnalysis } from '@/app/server/ai-usage-analysis.server';
import { AiUsageQueryError } from '@/app/server/ai-usage-query.server';
import { CapabilityError } from '@/app/server/capabilities/registry';
import type { CapabilityDefinition } from '@/app/server/capabilities/types';

const accountIdSchema = z.number().int().positive().optional();

export const aiUsageCapabilities: CapabilityDefinition[] = [
  {
    domain: 'aiUsage',
    verb: 'summary',
    title: 'AI 用量监控摘要',
    description: '返回 sub2api 账号/密钥/运维面板/排名与密钥发现摘要（与公开只读接口同口径脱敏）。',
    inputSchema: z.object({ accountId: accountIdSchema }),
    scope: 'aiUsage:read',
    feature: 'aiUsage',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { accountId } = params as { accountId?: number };
      try {
        const dashboard = await getAiUsageDashboard({ accountId });
        return {
          accounts: dashboard.accounts,
          keys: dashboard.keys,
          ops: dashboard.ops,
          rankings: dashboard.rankings,
          keyDiscovery: dashboard.keyDiscovery,
          updatedAt: dashboard.updatedAt,
        };
      } catch (error) {
        if (error instanceof AiUsageQueryError) throw new CapabilityError(error.status, error.message);
        throw error;
      }
    },
  },
  {
    domain: 'aiUsage',
    verb: 'analysis',
    title: 'AI 用量分析数据',
    description: '返回 3D/2D 用量分析数据：全部汇总的小时/天趋势与每个监控 Key 的个人趋势。',
    inputSchema: z.object({ accountId: accountIdSchema }),
    scope: 'aiUsage:read',
    feature: 'aiUsage',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { accountId } = params as { accountId?: number };
      try {
        return await getAiUsageAnalysis({ accountId });
      } catch (error) {
        if (error instanceof AiUsageQueryError) throw new CapabilityError(error.status, error.message);
        throw error;
      }
    },
  },
  {
    domain: 'aiUsage',
    verb: 'test',
    title: '测试 AI 用量数据源连接',
    description: '用当前配置测试 sub2api 数据源连接是否可用。',
    inputSchema: z.object({}),
    scope: 'aiUsage:read',
    feature: 'aiUsage',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => testAiUsageConnection(),
  },
];
