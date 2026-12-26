import { z } from 'zod';

import type { AuthContext } from '@/app/server/auth/guard.server';
import type { FeatureKey } from '@/app/server/features/manifest';

/**
 * 能力注册表类型（统一 HTTP / MCP / CLI / Skill 的唯一事实源）。
 *
 * 每个能力 = domain + verb；MCP 工具名为 `${domain}_${verb}`，
 * CLI 子命令为 `homeops ${domain} ${verb}`，HTTP 分派为
 * `POST /api/v1/capabilities/invoke { domain, verb, params }`。
 */

export const CONFIRM_LITERAL = 'CONFIRM' as const;

export interface CapabilityAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface CapabilityInvocation {
  /** 已经通过 inputSchema 校验的参数（服务端校验，非客户端承诺）。 */
  params: unknown;
  auth: AuthContext;
}

export type CapabilityHandler = (invocation: CapabilityInvocation) => Promise<unknown>;

export interface CapabilityDefinition {
  domain: string;
  verb: string;
  title: string;
  description: string;
  /** Zod 输入 schema。destructiveHint=true 时必须包含 confirm: z.literal('CONFIRM')。 */
  inputSchema: z.ZodType;
  /** 调用所需的最小 PermissionScope；OWNER 与 `*` 不受限。 */
  scope: string;
  annotations: CapabilityAnnotations;
  /** 危险操作确认提示；存在即表明 inputSchema 必须携带 confirm 字段。 */
  confirmLabel?: string;
  /** 所属 Feature（未填 = 核心能力，不随功能开关关闭）。 */
  feature?: FeatureKey;
  handler: CapabilityHandler;
}

/** 危险操作的统一确认字段（服务端由 Zod 强制校验）。 */
export function confirmField(description = '必须显式确认，值为 CONFIRM'): z.ZodLiteral<typeof CONFIRM_LITERAL> {
  return z.literal(CONFIRM_LITERAL).describe(description);
}
