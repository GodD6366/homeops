import assert from 'node:assert/strict';
import test from 'node:test';

import type { AuthContext } from '@/app/server/auth/guard.server';
import {
  CapabilityError,
  canAccessScope,
  describeCapability,
  getCapabilityRegistry,
} from '@/app/server/capabilities';
import { compactToolJsonSchema, toolInputSchemaForList } from '@/app/server/capabilities/tool-schema';

function authContext(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    authenticated: true,
    principal: 'bearer',
    userId: null,
    username: null,
    tokenId: 1,
    tokenName: 'test-token',
    isOwner: false,
    scopes: ['*'],
    ...overrides,
  };
}

const registry = getCapabilityRegistry();

test('每个能力都有 domain/verb/title/description/scope/inputSchema/annotations/handler', () => {
  assert.ok(registry.list().length > 30, '注册表应包含全部领域能力');
  for (const definition of registry.list()) {
    assert.ok(definition.domain && definition.verb, `${definition.domain}_${definition.verb} 缺少标识`);
    assert.ok(definition.title && definition.description, `${definition.domain}_${definition.verb} 缺少文档`);
    assert.ok(definition.scope, `${definition.domain}_${definition.verb} 缺少 scope`);
    assert.ok(definition.inputSchema, `${definition.domain}_${definition.verb} 缺少 inputSchema`);
    assert.ok(definition.annotations, `${definition.domain}_${definition.verb} 缺少 annotations`);
    assert.equal(typeof definition.handler, 'function', `${definition.domain}_${definition.verb} 缺少 handler`);
  }
});

test('发布 schema 去掉重复方言，nullable 与安全整数上限被折叠', () => {
  const compacted = compactToolJsonSchema({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    properties: {
      note: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
      producedAt: { type: 'integer', exclusiveMinimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      metadata: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
    },
  });
  assert.deepEqual(compacted, {
    type: 'object',
    properties: {
      note: { type: ['string', 'null'], minLength: 1 },
      producedAt: { type: 'integer', exclusiveMinimum: 0 },
      metadata: { type: 'object', additionalProperties: true },
    },
  });
});

test('大工具的清单不带入参，小工具仍直接带 schema', () => {
  const publish = (domain: string, verb: string) => {
    const definition = registry.get(domain, verb);
    assert.ok(definition, `${domain}_${verb}`);
    return toolInputSchemaForList(describeCapability(definition).inputSchema);
  };
  for (const [domain, verb] of [
    ['home', 'services_create'],
    ['home', 'services_update'],
  ] as const) {
    const published = publish(domain, verb);
    assert.equal(published.deferred, true, `${domain}_${verb} 应改走 homeops_describe`);
    assert.equal(published.inputSchema.additionalProperties, true);
    assert.equal(JSON.stringify(published.inputSchema).includes('"$schema"'), false);
  }
  for (const [domain, verb] of [
    ['home', 'services_list'],
    ['security', 'tokens_list'],
    ['home', 'services_delete'],
  ] as const) {
    assert.equal(publish(domain, verb).deferred, false, `${domain}_${verb} 应留在清单里`);
  }
  const createService = JSON.stringify(describeCapability(registry.get('home', 'services_create')!).inputSchema);
  assert.equal(createService.includes('"$schema"'), false);
  assert.equal(createService.includes('9007199254740991'), false);
  assert.ok(createService.includes('"href"'));
});

test('破坏性/危险能力必须携带 confirm 字段且服务端校验', () => {
  for (const definition of registry.list()) {
    if (definition.annotations.destructiveHint || definition.confirmLabel) {
      const schemaJson = JSON.stringify(describeCapability(definition).inputSchema);
      assert.ok(
        schemaJson.includes('confirm'),
        `${definition.domain}_${definition.verb} 必须包含 confirm 字段`,
      );
      assert.ok(
        describeCapability(definition).confirmRequired,
        `${definition.domain}_${definition.verb} 必须声明 confirmLabel`,
      );
    }
  }
});

test('OWNER 与 * 拥有全量 scope 放行，普通身份需要精确匹配', () => {
  assert.equal(canAccessScope(authContext({ isOwner: true, scopes: [] }), 'netdash:write'), true);
  assert.equal(canAccessScope(authContext({ scopes: ['*'] }), 'netdash:write'), true);
  assert.equal(canAccessScope(authContext({ scopes: ['netdash:read'] }), 'netdash:write'), false);
  assert.equal(canAccessScope(authContext({ scopes: ['home:widgets:read'] }), 'home:widgets:read'), true);
  assert.equal(canAccessScope({ ...authContext(), authenticated: false }, 'home:widgets:read'), false);
});

test('最小 scope 身份只看到授权工具（home:widgets:read）', async () => {
  const available = await registry.listAvailable(authContext({ scopes: ['home:widgets:read'] }));
  assert.ok(available.length > 0);
  assert.ok(available.every((item) => item.scope === 'home:widgets:read'));
  const tools = available.map((item) => `${item.domain}_${item.verb}`).sort();
  assert.ok(tools.includes('home_widgets_list'));
  assert.ok(tools.includes('home_services_list'));
  assert.ok(!tools.includes('home_services_create'));
});

test('scope 不足时调用返回 403 CapabilityError（不触达数据库）', async () => {
  await assert.rejects(
    registry.invoke('home', 'services_create', {}, authContext({ scopes: ['home:widgets:read'] })),
    (error: unknown) => error instanceof CapabilityError && error.status === 403,
  );
});

test('未知能力返回 404 CapabilityError', async () => {
  await assert.rejects(
    registry.invoke('nope', 'nothing', {}, authContext()),
    (error: unknown) => error instanceof CapabilityError && error.status === 404,
  );
});

test('危险操作缺少 confirm 时在 handler 前被 Zod 拒绝（400）', async () => {
  await assert.rejects(
    registry.invoke('home', 'services_delete', { id: 'svc-1' }, authContext()),
    (error: unknown) => error instanceof CapabilityError && error.status === 400,
  );
});

test('参数非法时返回 400 并带字段错误详情', async () => {
  await assert.rejects(
    registry.invoke('home', 'widgets_describe', { id: 'not-a-widget' }, authContext()),
    (error: unknown) => error instanceof CapabilityError && error.status === 400 && error.details !== null,
  );
});
