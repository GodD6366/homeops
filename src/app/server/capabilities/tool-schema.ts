/**
 * tools/list 每轮都进模型上下文。这里做两件事：
 * - 压缩 Zod 生成的 JSON Schema（去掉重复的 $schema、可折叠的 nullable、安全整数上限）。
 * - 压缩后仍然很大的入参不放进清单，调用前用 homeops_describe 取完整 schema。
 * 服务端仍用原来的 Zod schema 校验，这里只改发布形态。
 */

/**
 * 压缩后、加上 type:object 之后，超过这个字符数的入参就不进 tools/list。
 * 所以 home_services_create、home_services_update 按需查。
 */
export const MCP_INLINE_SCHEMA_MAX_CHARS = 1_000;

const JSON_SCHEMA_DRAFT = 'https://json-schema.org/draft/2020-12/schema';
const COMBINATOR_KEYS = ['anyOf', 'oneOf', 'allOf', 'not', '$ref'] as const;

const DEFERRED_INPUT_SCHEMA = {
  type: 'object' as const,
  additionalProperties: true,
  description: '入参不在清单里。先调用 homeops_describe，tool 传本工具名。',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullSchema(node: unknown): boolean {
  if (!isRecord(node) || node.type !== 'null') return false;
  return Object.keys(node).every((key) => key === 'type' || key === 'description' || key === 'title');
}

/** 把 anyOf: [T, {type:null}] 收成 type: [T, "null"]。真正的 oneOf/allOf 不动。 */
function collapseNullable(node: Record<string, unknown>): Record<string, unknown> {
  const branches = node.anyOf;
  if (!Array.isArray(branches) || branches.length !== 2) return node;
  const [left, right] = branches;
  const nullBranch = isNullSchema(left) ? left : isNullSchema(right) ? right : null;
  if (!nullBranch) return node;
  const typed = nullBranch === left ? right : left;
  if (!isRecord(typed) || COMBINATOR_KEYS.some((key) => key in typed)) return node;
  const type = typed.type;
  const types = typeof type === 'string'
    ? [type]
    : Array.isArray(type) && type.every((item) => typeof item === 'string')
      ? [...type]
      : null;
  if (!types) return node;

  const merged: Record<string, unknown> = { ...node };
  delete merged.anyOf;
  for (const [key, value] of Object.entries(typed)) {
    if (key === 'type') continue;
    if (key in merged && JSON.stringify(merged[key]) !== JSON.stringify(value)) return node;
    merged[key] = value;
  }
  if (!types.includes('null')) types.push('null');
  merged.type = types;
  return merged;
}

function compactNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(compactNode);
  if (!isRecord(node)) return node;

  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema' && (value === JSON_SCHEMA_DRAFT || typeof value === 'string')) continue;
    next[key] = compactNode(value);
  }

  const collapsed = collapseNullable(next);
  if (isRecord(collapsed.additionalProperties) && Object.keys(collapsed.additionalProperties).length === 0) {
    collapsed.additionalProperties = true;
  }
  if (
    isRecord(collapsed.propertyNames)
    && Object.keys(collapsed.propertyNames).length === 1
    && collapsed.propertyNames.type === 'string'
  ) {
    delete collapsed.propertyNames;
  }
  if (collapsed.maximum === Number.MAX_SAFE_INTEGER) delete collapsed.maximum;
  if (collapsed.minimum === Number.MIN_SAFE_INTEGER) delete collapsed.minimum;
  return collapsed;
}

/** 发布给 MCP / capabilities 的 schema。Zod 校验不走这里。 */
export function compactToolJsonSchema(schema: unknown): Record<string, unknown> {
  const compacted = compactNode(schema);
  return isRecord(compacted) ? compacted : {};
}

/** 清单里的入参。deferred 时模型应先 homeops_describe。 */
export function toolInputSchemaForList(schema: object): {
  inputSchema: { type: 'object'; [key: string]: unknown };
  deferred: boolean;
} {
  const full = { ...schema, type: 'object' as const };
  if (JSON.stringify(full).length <= MCP_INLINE_SCHEMA_MAX_CHARS) {
    return { inputSchema: full, deferred: false };
  }
  return { inputSchema: { ...DEFERRED_INPUT_SCHEMA }, deferred: true };
}

export function toolDescriptionForList(description: string, deferred: boolean): string {
  if (!deferred) return description;
  return `${description} 入参先调用 homeops_describe。`;
}
