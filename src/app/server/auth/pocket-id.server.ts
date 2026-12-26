import { createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import * as oidc from 'openid-client';

import { getRepositories } from '@/app/server/repositories';

const COOKIE = '__Host-homeops-pocket-id';
const TTL = 300;
const cookieOptions = { secure: true, httpOnly: true, path: '/', sameSite: 'lax' } as const;

/** 只允许一个显式绑定的 sub → 现有 OWNER 用户名，不按邮箱或用户名自动关联。 */
export function pocketIdConfig() {
  const issuer = process.env.POCKET_ID_ISSUER?.trim().replace(/\/$/, '');
  if (!issuer || !URL.canParse(issuer) || !issuer.startsWith('https://') || new URL(issuer).origin !== issuer) return null;
  const subject = process.env.POCKET_ID_SUB?.trim();
  const username = process.env.POCKET_ID_USERNAME?.trim();
  const origin = process.env.BETTER_AUTH_URL?.trim().replace(/\/$/, '');
  if (!subject || !username || !origin || !URL.canParse(origin) ||
      new URL(origin).origin !== origin || !origin.startsWith('https://')) return null;
  return {
    issuer, subject, username, origin,
    clientId: process.env.POCKET_ID_CLIENT_ID?.trim() || 'homeops',
    redirectUri: `${origin}/api/pocket-id/callback`,
  };
}

async function discover({ issuer, clientId }: { issuer: string; clientId: string }) {
  // Code Flow 默认信任 TLS；额外强制使用 JWKS 验证 ID Token 签名。
  return oidc.discovery(new URL(issuer), clientId, undefined, oidc.None(), {
    timeout: 8, execute: [oidc.enableNonRepudiationChecks],
  });
}

export const pocketId = {
  id: 'pocket-id',
  endpoints: {
    startPocketId: createAuthEndpoint('/pocket-id/start', {
      method: 'POST', metadata: { allowedMediaTypes: ['application/x-www-form-urlencoded'] },
    }, async (ctx) => {
      ctx.setHeader('Cache-Control', 'no-store');
      const config = pocketIdConfig();
      if (!config || ctx.request?.headers.get('origin') !== config.origin) {
        throw ctx.error('FORBIDDEN', { message: '未启用 Pocket ID 或来源不匹配' });
      }
      let url: URL;
      try {
        const client = await discover(config);
        const verifier = oidc.randomPKCECodeVerifier();
        const state = oidc.randomState();
        const nonce = oidc.randomNonce();
        url = oidc.buildAuthorizationUrl(client, {
          redirect_uri: config.redirectUri, scope: 'openid', response_type: 'code', state, nonce,
          code_challenge_method: 'S256', code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        });
        const flow = { verifier, state, nonce, expires: Date.now() + TTL * 1000 };
        await ctx.setSignedCookie(COOKIE, Buffer.from(JSON.stringify(flow)).toString('base64url'),
          ctx.context.secret, { ...cookieOptions, maxAge: TTL });
      } catch {
        throw ctx.redirect('/login?pocketId=failed');
      }
      throw ctx.redirect(url.href);
    }),
    finishPocketId: createAuthEndpoint('/pocket-id/callback', { method: 'GET' }, async (ctx) => {
      ctx.setHeader('Cache-Control', 'no-store');
      ctx.setHeader('Referrer-Policy', 'no-referrer');
      ctx.setCookie(COOKIE, '', { ...cookieOptions, maxAge: 0 });
      try {
        const config = pocketIdConfig();
        const signed = await ctx.getSignedCookie(COOKIE, ctx.context.secret);
        if (!config || !signed || !ctx.request) throw new Error();
        const flow = JSON.parse(Buffer.from(signed, 'base64url').toString());
        const callback = new URL(config.redirectUri);
        callback.search = new URL(ctx.request.url).search;
        if (!(flow.expires > Date.now()) || callback.searchParams.get('state') !== flow.state) throw new Error();
        const tokens = await oidc.authorizationCodeGrant(await discover(config), callback, {
          expectedState: flow.state, expectedNonce: flow.nonce, pkceCodeVerifier: flow.verifier, idTokenExpected: true,
        });
        if (tokens.claims()?.sub !== config.subject) throw new Error();
        const adapter = ctx.context.internalAdapter;
        const local = await getRepositories().auth.getUserByUsername(config.username);
        if (!local) throw new Error();
        const user = await adapter.findUserById(local.id);
        const owner = await getRepositories().instanceOwner.getOwner();
        if (!user || owner?.username !== config.username || !('username' in user) || user.username !== owner.username) throw new Error();
        const session = await adapter.createSession(user.id, false);
        if (!session) throw new Error();
        await setSessionCookie(ctx, { session, user }, false);
      } catch {
        // 不回显或记录授权码、令牌、用户标识或上游错误。
        throw ctx.redirect('/login?pocketId=failed');
      }
      throw ctx.redirect('/homepage');
    }),
  },
};