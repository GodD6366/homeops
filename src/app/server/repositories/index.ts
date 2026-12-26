import { AiUsageRepository } from '@/app/server/repositories/ai-usage.repository';
import { getDatabase } from '@/app/server/database';
import type { DatabaseClient } from '@/app/server/repositories/types';
import { AIConfigRepository } from '@/app/server/repositories/ai-config.repository';
import { ApiTokenRepository } from '@/app/server/repositories/api-token.repository';
import { AppConfigRepository } from '@/app/server/repositories/app-config.repository';
import { AuthRepository } from '@/app/server/repositories/auth.repository';
import { AwtrixRepository } from '@/app/server/repositories/awtrix.repository';
import { InstanceOwnerRepository } from '@/app/server/repositories/instance-owner.repository';
import { NetDashRepository } from '@/app/server/repositories/netdash.repository';
import { RecoveryCodeRepository } from '@/app/server/repositories/recovery-code.repository';
import { WebhookClientRepository } from '@/app/server/repositories/webhook-client.repository';
import { WebhookRepository } from '@/app/server/repositories/webhook.repository';

/**
 * 领域 Repository 聚合。
 * 应用服务、Route Handler、后台任务一律通过本层访问数据库，禁止直接导入 Prisma Client。
 */

export interface Repositories {
  instanceOwner: InstanceOwnerRepository;
  aiUsage: AiUsageRepository;
  appConfig: AppConfigRepository;
  aiConfig: AIConfigRepository;
  auth: AuthRepository;
  apiToken: ApiTokenRepository;
  recoveryCode: RecoveryCodeRepository;
  webhookClient: WebhookClientRepository;
  webhook: WebhookRepository;
  awtrix: AwtrixRepository;
  netdash: NetDashRepository;
}

export function createRepositories(db: DatabaseClient): Repositories {
  return {
    instanceOwner: new InstanceOwnerRepository(db),
    aiUsage: new AiUsageRepository(db),
    appConfig: new AppConfigRepository(db),
    aiConfig: new AIConfigRepository(db),
    auth: new AuthRepository(db),
    apiToken: new ApiTokenRepository(db),
    recoveryCode: new RecoveryCodeRepository(db),
    webhookClient: new WebhookClientRepository(db),
    webhook: new WebhookRepository(db),
    awtrix: new AwtrixRepository(db),
    netdash: new NetDashRepository(db),
  };
}

const globalForRepositories = globalThis as unknown as { __homeopsRepositories?: Repositories };

/** 当前进程唯一的 Repository 集合（基于运行时选中的数据库客户端）。 */
export function getRepositories(): Repositories {
  globalForRepositories.__homeopsRepositories ??= createRepositories(getDatabase());
  return globalForRepositories.__homeopsRepositories;
}
