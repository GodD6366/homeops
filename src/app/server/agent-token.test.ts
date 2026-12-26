import assert from 'node:assert/strict';
import test from 'node:test';

import { DELETE, GET, POST } from '@/app/api/v1/agent/token/route';
import { GET as capabilitiesGet } from '@/app/api/v1/capabilities/route';
import { GET as publicOpenApiGet } from '@/app/api/v1/public/openapi.json/route';
import { parseCreateMcpTokenPayload } from '@/app/server/mcp-token.server';
import {
  findDisallowedScopes,
  HOMEOPS_MCP_TOKEN_NAME,
  MCP_DEFAULT_FULL_SCOPES,
  normalizeTokenScopes,
  OPENCLAW_MCP_SCOPES,
} from '@/app/types/token-scopes.type';

test('MCP 接入页 Token 接口：未认证时拒绝查看、签发与撤销', async () => {
  const list = await GET(new Request('http://localhost/api/v1/agent/token', { method: 'GET' }));
  assert.equal(list.status, 401);

  const create = await POST(new Request('http://localhost/api/v1/agent/token', { method: 'POST' }));
  assert.equal(create.status, 401);

  const revoke = await DELETE(new Request('http://localhost/api/v1/agent/token', { method: 'DELETE' }));
  assert.equal(revoke.status, 401);
});

test('MCP Token 签发参数：默认全权限 (*)，可缩小 scope，非法/空 scope 拒绝', () => {
  const defaults = parseCreateMcpTokenPayload(undefined);
  assert.equal(defaults.ok, true);
  if (defaults.ok) {
    assert.equal(defaults.data.name, HOMEOPS_MCP_TOKEN_NAME);
    assert.deepEqual(defaults.data.scopes, [...MCP_DEFAULT_FULL_SCOPES]);
    assert.equal(defaults.data.expiresAt, null);
    assert.equal(defaults.data.revokePrevious, false);
  }

  const narrowed = parseCreateMcpTokenPayload({
    name: 'codex-readonly',
    scopes: ['home:widgets:read', 'netdash:read', 'home:widgets:read'],
  });
  assert.equal(narrowed.ok, true);
  if (narrowed.ok) {
    assert.equal(narrowed.data.name, 'codex-readonly');
    assert.deepEqual(narrowed.data.scopes, ['home:widgets:read', 'netdash:read']);
  }

  assert.deepEqual(normalizeTokenScopes(['*', 'netdash:read']), ['*']);
  assert.equal(parseCreateMcpTokenPayload({ scopes: [] }).ok, false);
  assert.equal(parseCreateMcpTokenPayload({ scopes: ['not:a:scope'] }).ok, false);
});

test('旧 Token 防提权：受限 Token 不能签发 * 或超出自身范围的权限', () => {
  assert.deepEqual(
    findDisallowedScopes({ isOwner: true, scopes: [] }, ['*']),
    [],
  );
  assert.deepEqual(
    findDisallowedScopes({ isOwner: false, scopes: ['*'] }, [...OPENCLAW_MCP_SCOPES]),
    [],
  );

  // 旧受限 Token（仅含 admin:tokens + home:widgets:read）不能提权签发 * 或 netdash:write
  assert.deepEqual(
    findDisallowedScopes({ isOwner: false, scopes: ['admin:tokens', 'home:widgets:read'] }, ['*']),
    ['*'],
  );
  assert.deepEqual(
    findDisallowedScopes({ isOwner: false, scopes: ['admin:tokens', 'home:widgets:read'] }, ['home:widgets:read', 'netdash:write']),
    ['netdash:write'],
  );
  assert.deepEqual(
    findDisallowedScopes({ isOwner: false, scopes: ['admin:tokens', 'home:widgets:read'] }, ['home:widgets:read']),
    [],
  );
});

test('机器 JSON 与按权限工具 schema 端点保持可用且边界正确', async () => {
  const openapiRes = await publicOpenApiGet(new Request('http://localhost/api/v1/public/openapi.json'));
  assert.equal(openapiRes.status, 200);
  const openapiPayload = (await openapiRes.json()) as { data?: { openapi?: string; info?: { description?: string } } };
  assert.equal(openapiPayload.data?.openapi, '3.1.0');
  assert.equal(openapiPayload.data?.info?.description?.includes('/admin/api-docs'), false);

  const capabilitiesRes = await capabilitiesGet(new Request('http://localhost/api/v1/capabilities'));
  assert.equal(capabilitiesRes.status, 401);
});
