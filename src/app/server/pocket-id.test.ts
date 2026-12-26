import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const origin = 'https://homeops.example:6443';
const issuer = 'https://id.example.org';
const base = `${origin}/api/auth/pocket-id`;
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

test('Pocket ID: signed OIDC code flow issues only the pinned OWNER session', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'homeops-oidc-'));
  Object.assign(process.env, {
    DATABASE_PROVIDER: 'sqlite', DATABASE_URL: `file:${dir}/test.db`, BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'), CONFIG_ENCRYPTION_KEY: 'test:' + randomBytes(32).toString('base64'),
  });
  const { updateAppSetting, updateAppSettings } = await import('@/app/server/app-config.server');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy',
    '--schema', 'prisma/sqlite/schema.prisma'], { stdio: 'pipe' });
  const { auth } = await import('@/app/server/auth/auth.server');
  const { getRepositories } = await import('@/app/server/repositories');
  const { getSessionAuthContext } = await import('@/app/server/auth/guard.server');
  const { GET } = await import('@/app/api/pocket-id/callback/route');
  const repos = getRepositories();
  const user = await repos.auth.createUserWithPassword({
    username: 'owner', email: 'owner@local.invalid', passwordHash: 'unused',
  });
  await repos.instanceOwner.createOwner({ username: 'owner', passwordHash: 'unused' });
  const start = () => auth.handler(new Request(`${base}/start`, {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: '',
  }));
  assert.equal((await start()).status, 403);
  await updateAppSettings([
    { key: 'POCKET_ID_ISSUER', value: issuer },
    { key: 'POCKET_ID_SUB', value: 'pinned' },
    { key: 'POCKET_ID_USERNAME', value: 'owner' },
  ]);
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let params: URLSearchParams;
  let mode = '';
  let pkceValid = false;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    switch (String(url)) {
      case `${issuer}/.well-known/openid-configuration`:
        return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, id_token_signing_alg_values_supported: ['RS256'] });
      case `${issuer}/keys`:
        return Response.json({ keys: [keys.publicKey.export({ format: 'jwk' })] });
      case `${issuer}/token`: {
        const body = new URLSearchParams(String(init.body));
        pkceValid = body.get('client_id') === 'homeops' && body.get('redirect_uri') === `${origin}/api/pocket-id/callback` &&
          createHash('sha256').update(body.get('code_verifier')!).digest('base64url') === params.get('code_challenge');
        const now = Math.floor(Date.now() / 1000);
        const claims = { iss: issuer, aud: mode === 'aud' ? 'other' : 'homeops', iat: now, exp: now + 120,
          sub: mode === 'sub' ? 'other' : 'pinned', email: user.email,
          nonce: mode === 'nonce' ? 'other' : params.get('nonce') };
        const data = `${encode({ alg: 'RS256' })}.${encode(claims)}`;
        const signature = sign('sha256', Buffer.from(data), keys.privateKey);
        if (mode === 'signature') signature[0] ^= 1;
        return Response.json({ token_type: 'Bearer', access_token: 'unused',
          id_token: `${data}.${signature.toString('base64url')}` });
      }
      default: throw new Error('Unexpected fetch');
    }
  });
  for (mode of ['state', 'nonce', 'sub', 'aud', 'signature', 'user', 'success']) {
    await updateAppSetting('POCKET_ID_USERNAME', mode === 'user' ? 'missing' : 'owner');
    const response = await start();
    assert.equal(response.status, 302);
    params = new URL(response.headers.get('location')!).searchParams;
    assert.equal(params.get('code_challenge_method'), 'S256');
    const cookie = response.headers.getSetCookie()[0].split(';')[0];
    const state = mode === 'state' ? 'other' : params.get('state');
    const result = await GET(new Request(`${origin}/api/pocket-id/callback?code=test&state=${state}`, { headers: { cookie } }));
    const session = result.headers.getSetCookie().find(value => value.includes('session_token='));
    if (mode !== 'success') {
      assert.equal(result.headers.get('location'), '/login?pocketId=failed', mode);
      assert.ok(!session, mode);
    } else {
      assert.equal(result.headers.get('location'), '/homepage');
      assert.ok(session && pkceValid);
      const ctx = await getSessionAuthContext(new Headers({ cookie: session.split(';')[0] }));
      assert.equal(ctx.userId, user.id);
      assert.ok(ctx.isOwner);
    }
  }
  assert.equal(await repos.auth.countUsers(), 1);
});