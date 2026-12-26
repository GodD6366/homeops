import assert from 'node:assert/strict';
import test from 'node:test';

import {
  APP_SETTING_DEFINITIONS,
  BARK_KEY_SETTING_KEY,
} from '@/app/server/app-config.server';

test('registers BARK_KEY as a sensitive internal notification setting', () => {
  const definition = APP_SETTING_DEFINITIONS.find((item) => item.key === BARK_KEY_SETTING_KEY);

  assert.ok(definition);
  assert.equal(definition.group, '通知');
  assert.equal(definition.type, 'password');
  assert.equal(definition.sensitive, true);
});

test('registers BARK_SERVER_URL as a notification setting', () => {
  const definition = APP_SETTING_DEFINITIONS.find((item) => item.key === 'BARK_SERVER_URL');

  assert.ok(definition);
  assert.equal(definition.group, '通知');
  assert.equal(definition.type, 'text');
  assert.equal(definition.sensitive, undefined);
});

test('registers Homepage widget credentials as encrypted local settings', () => {
  const expectedSensitiveKeys = [
    'LUCKY_OPEN_TOKEN',
    'LINKWARDEN_API_KEY',
    'KARAKEEP_API_KEY',
    'MILOCO_TOKEN',
    'PROXMOX_TOKEN_SECRET',
  ];

  for (const key of expectedSensitiveKeys) {
    const definition = APP_SETTING_DEFINITIONS.find((item) => item.key === key);
    assert.ok(definition, `${key} should be registered`);
    assert.equal(definition.group, '首页服务');
    assert.equal(definition.type, 'password');
    assert.equal(definition.sensitive, true);
  }

  assert.equal(APP_SETTING_DEFINITIONS.some((item) => item.key === 'HOMEPAGE_SERVICES_CONFIG'), false);
  assert.equal(APP_SETTING_DEFINITIONS.some((item) => item.key === 'KARAKEEP_DB_PATH'), false);
});

test('does not expose removed XMGPT settings', () => {
  assert.equal(
    APP_SETTING_DEFINITIONS.some((item) => /^(XIAOAI|XIAOMI_PASSTOKEN|XMGPT)/.test(item.key)),
    false,
  );
});
