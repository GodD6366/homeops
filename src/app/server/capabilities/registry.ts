import { z } from 'zod';

import type { AuthContext } from '@/app/server/auth/guard.server';
import { compactToolJsonSchema } from '@/app/server/capabilities/tool-schema';
import { isFeatureEnabled } from '@/app/server/features/features.server';
import type { CapabilityDefinition } from '@/app/server/capabilities/types';

/** 能力执行失败：status 对齐 HTTP 语义，由 HTTP 分派与 MCP 各自映射。 */
export class CapabilityError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'CapabilityError';
  }
}

export function capabilityToolName(domain: string, verb: string): string {
  return `${domain}_${verb}`;
}

/** OWNER 与 `*` 放行一切；否则要求 scopes 包含目标 scope。 */
export function canAccessScope(auth: AuthContext, scope: string): boolean {
  if (!auth.authenticated) return false;
  if (auth.isOwner || auth.scopes.includes('*')) return true;
  return auth.scopes.includes(scope);
}

function schemaHasConfirm(schema: z.ZodType): boolean {
  if (schema instanceof z.ZodObject) return 'confirm' in schema.shape;
  if (schema instanceof z.ZodIntersection) {
    const def = (schema as unknown as { _zod: { def: { left: z.ZodType; right: z.ZodType } } })._zod.def;
    return schemaHasConfirm(def.left) || schemaHasConfirm(def.right);
  }
  return false;
}

function hasConfirmField(definition: CapabilityDefinition): boolean {
  return schemaHasConfirm(definition.inputSchema);
}

export interface CapabilityManifestEntry {
  tool: string;
  domain: string;
  verb: string;
  title: string;
  description: string;
  scope: string;
  feature: string | null;
  confirmRequired: boolean;
  confirmLabel: string | null;
  annotations: CapabilityDefinition['annotations'];
  inputSchema: object;
}

export function describeCapability(definition: CapabilityDefinition): CapabilityManifestEntry {
  return {
    tool: capabilityToolName(definition.domain, definition.verb),
    domain: definition.domain,
    verb: definition.verb,
    title: definition.title,
    description: definition.description,
    scope: definition.scope,
    feature: definition.feature ?? null,
    confirmRequired: Boolean(definition.confirmLabel),
    confirmLabel: definition.confirmLabel ?? null,
    annotations: definition.annotations,
    inputSchema: compactToolJsonSchema(z.toJSONSchema(definition.inputSchema, { io: 'input' })),
  };
}

export class CapabilityRegistry {
  private readonly definitions: CapabilityDefinition[] = [];
  private readonly byTool = new Map<string, CapabilityDefinition>();

  register(...definitions: CapabilityDefinition[]): this {
    for (const definition of definitions) {
      const tool = capabilityToolName(definition.domain, definition.verb);
      if (this.byTool.has(tool)) throw new Error(`能力工具重复注册：${tool}`);
      if (definition.annotations.destructiveHint && !hasConfirmField(definition)) {
        throw new Error(`破坏性能力 ${tool} 必须包含 confirm 字段`);
      }
      if (definition.confirmLabel && !hasConfirmField(definition)) {
        throw new Error(`能力 ${tool} 声明了 confirmLabel 但缺少 confirm 字段`);
      }
      this.byTool.set(tool, definition);
      this.definitions.push(definition);
    }
    return this;
  }

  get(domain: string, verb: string): CapabilityDefinition | undefined {
    return this.byTool.get(capabilityToolName(domain, verb));
  }

  list(): readonly CapabilityDefinition[] {
    return this.definitions;
  }

  /** scope + feature 双重过滤后的可见能力。 */
  async listAvailable(auth: AuthContext): Promise<CapabilityDefinition[]> {
    const available: CapabilityDefinition[] = [];
    for (const definition of this.definitions) {
      if (!canAccessScope(auth, definition.scope)) continue;
      if (definition.feature && !(await isFeatureEnabled(definition.feature))) continue;
      available.push(definition);
    }
    return available;
  }

  /** 统一调用入口：scope 校验 → feature 校验 → Zod 校验 → handler。 */
  async invoke(domain: string, verb: string, params: unknown, auth: AuthContext): Promise<unknown> {
    const definition = this.get(domain, verb);
    if (!definition) throw new CapabilityError(404, `未知能力：${capabilityToolName(domain, verb)}`);
    if (!canAccessScope(auth, definition.scope)) {
      throw new CapabilityError(403, `权限不足：缺少 ${definition.scope}`);
    }
    if (definition.feature && !(await isFeatureEnabled(definition.feature))) {
      throw new CapabilityError(403, `功能模块已禁用：${definition.feature}`);
    }
    const parsed = definition.inputSchema.safeParse(params ?? {});
    if (!parsed.success) {
      throw new CapabilityError(400, '参数无效', parsed.error.flatten().fieldErrors);
    }
    try {
      return await definition.handler({ params: parsed.data, auth });
    } catch (error) {
      if (error instanceof CapabilityError) throw error;
      console.error(`能力 ${capabilityToolName(domain, verb)} 执行失败:`, error);
      throw new CapabilityError(500, error instanceof Error ? error.message : '能力执行失败');
    }
  }
}
