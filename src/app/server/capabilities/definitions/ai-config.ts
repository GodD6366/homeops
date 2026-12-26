import { z } from 'zod';

import { getMaskedConfig, mapFrontendFieldsToDb } from '@/app/server/ai-config.server';
import { testAIConnection } from '@/app/server/ai-client.server';
import { CapabilityError } from '@/app/server/capabilities/registry';
import type { CapabilityDefinition } from '@/app/server/capabilities/types';
import { getRepositories } from '@/app/server/repositories';
import type { AIConfigPatch } from '@/app/server/repositories/ai-config.repository';

const aiConfigUpdateSchema = z.object({
  OPENAI_API_KEY: z.string().max(1_000).optional(),
  OPENAI_BASE_URL: z.string().max(2_000).optional(),
  OPENAI_FAST_MODEL: z.string().max(200).optional(),
  OPENAI_TEXT_MODEL: z.string().max(200).optional(),
  OPENAI_VLM_MODEL: z.string().max(200).optional(),
  OPENAI_EMBEDDING_MODEL: z.string().max(200).optional(),
}).refine((value) => Object.keys(value).length > 0, { message: '至少提供一个需要更新的字段' });

export const aiConfigCapabilities: CapabilityDefinition[] = [
  {
    domain: 'aiConfig',
    verb: 'get',
    title: '读取 AI 服务配置（脱敏）',
    description: '返回当前 AI 服务配置，API Key 已掩码显示。',
    inputSchema: z.object({}),
    scope: 'aiConfig:read',
    feature: 'aiConfig',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => getMaskedConfig(),
  },
  {
    domain: 'aiConfig',
    verb: 'test',
    title: '测试 AI 服务连接',
    description: '用当前配置向兼容 OpenAI 的端点发起一次连接测试。',
    inputSchema: z.object({}),
    scope: 'aiConfig:read',
    feature: 'aiConfig',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async () => testAIConnection(),
  },
  {
    domain: 'aiConfig',
    verb: 'update',
    title: '更新 AI 服务配置',
    description: '更新 API Key / Base URL / 各模型映射；API Key 加密存储，返回掩码结果。',
    inputSchema: aiConfigUpdateSchema,
    scope: 'aiConfig:write',
    feature: 'aiConfig',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    handler: async ({ params }) => {
      const input = params as z.infer<typeof aiConfigUpdateSchema>;
      const updateData = mapFrontendFieldsToDb(input);
      if (Object.keys(updateData).length === 0) throw new CapabilityError(400, '没有需要更新的字段');
      await getRepositories().aiConfig.updateFirst(updateData as AIConfigPatch);
      const result = await getMaskedConfig();
      return { ...result, message: '配置已更新' };
    },
  },
];
