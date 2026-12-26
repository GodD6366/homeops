import { z } from 'zod';

import type { CapabilityDefinition } from '@/app/server/capabilities/types';
import {
  getFeatureStates,
  invalidateFeatureCache,
  setFeatureAnonymousRead,
  setFeatureEnabled,
} from '@/app/server/features/features.server';
import { FEATURE_KEYS } from '@/app/server/features/manifest';

const featureSetSchema = z.object({
  key: z.enum(FEATURE_KEYS),
  enabled: z.boolean(),
  anonymousRead: z.boolean().optional(),
});

export const featuresCapabilities: CapabilityDefinition[] = [
  {
    domain: 'features',
    verb: 'list',
    title: '列出功能模块状态',
    description: '返回全部功能模块的可用/启用/匿名只读/运行状态与依赖。',
    inputSchema: z.object({}),
    scope: 'admin:features',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => ({ features: await getFeatureStates() }),
  },
  {
    domain: 'features',
    verb: 'set',
    title: '更新功能开关',
    description: '启用/停用模块或调整匿名只读；禁用只停止页面/API/任务，不删除数据。',
    inputSchema: featureSetSchema,
    scope: 'admin:features',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      const input = params as z.infer<typeof featureSetSchema>;
      await setFeatureEnabled(input.key, input.enabled);
      if (input.anonymousRead !== undefined) {
        await setFeatureAnonymousRead(input.key, input.anonymousRead);
      }
      invalidateFeatureCache();
      const states = await getFeatureStates();
      return { key: input.key, enabled: input.enabled, anonymousRead: input.anonymousRead ?? null, state: states.find((item) => item.key === input.key) };
    },
  },
];
