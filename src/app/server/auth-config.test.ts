import assert from 'node:assert/strict';
import test from 'node:test';

import {
  resolveRequestTrustedOrigin,
  resolveSessionConfig,
  shouldUseSecureAuthCookies,
} from '@/app/server/auth/config.server';

test('only requires Secure auth cookies for an explicit HTTPS site URL', () => {
  assert.equal(shouldUseSecureAuthCookies(undefined), false);
  assert.equal(shouldUseSecureAuthCookies('http://10.23.42.13:9999'), false);
  assert.equal(shouldUseSecureAuthCookies('https://server.example.com'), true);
});

test('trusts a direct LAN HTTP origin when it matches the request host', () => {
  const request = new Request('http://10.23.42.13:9999/api/auth/sign-in/username', {
    headers: {
      host: '10.23.42.13:9999',
      origin: 'http://10.23.42.13:9999',
    },
  });

  assert.equal(resolveRequestTrustedOrigin(request), 'http://10.23.42.13:9999');
});

test('uses forwarded host and protocol behind a reverse proxy', () => {
  const request = new Request('http://127.0.0.1:9999/api/auth/sign-in/username', {
    headers: {
      host: '127.0.0.1:9999',
      origin: 'https://server.example.com',
      'x-forwarded-host': 'server.example.com',
      'x-forwarded-proto': 'https',
    },
  });

  assert.equal(resolveRequestTrustedOrigin(request), 'https://server.example.com');
});

test('does not trust an Origin that differs from the effective request host', () => {
  const request = new Request('http://10.23.42.13:9999/api/auth/sign-in/username', {
    headers: {
      host: '10.23.42.13:9999',
      origin: 'https://attacker.example.com',
    },
  });

  assert.equal(resolveRequestTrustedOrigin(request), 'http://10.23.42.13:9999');
});

test('defaults session lifetime to 365 days and clamps to the 400-day cookie Max-Age limit', () => {
  const MAX_COOKIE_SECONDS = 400 * 24 * 60 * 60;
  const defaults = resolveSessionConfig({} as NodeJS.ProcessEnv);
  assert.equal(defaults.expiresIn, 365 * 24 * 60 * 60);
  assert.ok(defaults.expiresIn <= MAX_COOKIE_SECONDS);
  assert.equal(defaults.updateAge, 24 * 60 * 60);
  assert.equal(defaults.freshAge, 0);

  const clamped = resolveSessionConfig({
    SESSION_MAX_AGE_DAYS: '3650',
  } as unknown as NodeJS.ProcessEnv);
  assert.equal(clamped.expiresIn, MAX_COOKIE_SECONDS);

  const custom = resolveSessionConfig({
    SESSION_MAX_AGE_DAYS: '90',
    SESSION_FRESH_AGE_DAYS: '2',
  } as unknown as NodeJS.ProcessEnv);
  assert.equal(custom.expiresIn, 90 * 24 * 60 * 60);
  assert.equal(custom.freshAge, 2 * 24 * 60 * 60);
});
