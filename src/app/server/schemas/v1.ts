import { z } from 'zod';

import { FEATURE_KEYS } from '@/app/server/features/manifest';
import { TOKEN_SCOPES } from '@/app/types/token-scopes.type';

/** v1 API 输入 schema（Zod 同时作为 OpenAPI schema 来源）。 */

export const featureKeySchema = z.enum(FEATURE_KEYS);

export const updateFeatureSchema = z.object({
  enabled: z.boolean(),
  anonymousRead: z.boolean().optional(),
});

export { TOKEN_SCOPES };

export const createTokenSchema = z.object({
  name: z.string().min(1).max(60),
  scopes: z.array(z.enum([...TOKEN_SCOPES])).min(1).default(['admin:settings']),
  /** 到期 Unix 秒；缺省一年，null/0 = 永不过期。 */
  expiresAt: z.number().int().nonnegative().nullable().optional().default(null),
});


export const settingsUpdateSchema = z.object({
  key: z.string().min(1),
  value: z.union([z.string(), z.boolean(), z.number()]).optional(),
  reset: z.boolean().optional(),
});

export const restoreJobSchema = z.object({
  backupId: z.string().min(1),
});

export const ipParamSchema = z.string().regex(/^[a-zA-Z0-9:.%]+$/);
