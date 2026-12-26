import assert from 'node:assert/strict';
import test from 'node:test';

import { isLanIpHostname } from '@/app/server/netdash-access.server';

test('allows private IPv4 hosts with ports', () => {
  assert.equal(isLanIpHostname('10.23.42.13:3001'), true);
  assert.equal(isLanIpHostname('192.168.1.10'), true);
  assert.equal(isLanIpHostname('172.20.0.5:3001'), true);
});

test('allows local IPv6 hosts but not public or domain hosts', () => {
  assert.equal(isLanIpHostname('[fd00::44]:3001'), true);
  assert.equal(isLanIpHostname('127.0.0.1:3001'), true);
  assert.equal(isLanIpHostname('8.8.8.8:3001'), false);
  assert.equal(isLanIpHostname('netdash.example.com'), false);
});
