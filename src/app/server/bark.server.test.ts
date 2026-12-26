import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildBarkPayload,
  buildBarkPushUrl,
  markdownToPlainText,
  normalizeBarkServerUrl,
} from '@/app/server/bark.server';

test('normalizes Bark server URLs', () => {
  assert.equal(normalizeBarkServerUrl(''), 'https://api.day.app');
  assert.equal(normalizeBarkServerUrl('bark.example.com/'), 'https://bark.example.com');
  assert.equal(normalizeBarkServerUrl('https://bark.example.com/push'), 'https://bark.example.com');
  assert.equal(buildBarkPushUrl('http://10.23.42.18:8080'), 'http://10.23.42.18:8080/push');
});

test('converts common Markdown to plain text', () => {
  assert.equal(
    markdownToPlainText('### 🔔 标题\n\n- **重点**\n- [链接](https://example.com)\n\n> 引用'),
    '🔔 标题\n\n• 重点\n• 链接 (https://example.com)\n\n引用',
  );
});

test('builds a Bark payload with markdown and plain-text fallback', () => {
  const payload = buildBarkPayload('device-key', '🚨 告警', ['### 第一行', '- **第二行**'], {
    level: 'timeSensitive',
  });

  assert.deepEqual(payload, {
    device_key: 'device-key',
    title: '🚨 告警',
    body: '第一行\n\n• 第二行',
    markdown: '### 第一行\n\n- **第二行**',
    group: 'homeops',
    isArchive: 1,
    level: 'timeSensitive',
  });
});

test('drops markdown when both copies would exceed the APNs budget', () => {
  const payload = buildBarkPayload('device-key', '标题', '中'.repeat(2000));
  const body = String(payload.body);

  assert.equal(payload.markdown, undefined);
  assert.ok(Buffer.byteLength(body, 'utf8') <= 3500);
  assert.ok(body.endsWith('…'));
});
