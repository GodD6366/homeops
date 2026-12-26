import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveLuckyIpdbOpenTokens } from '@/app/server/lucky.server';

test('uses the global Lucky token first and keeps the IPDB token as fallback', () => {
  assert.deepEqual(
    resolveLuckyIpdbOpenTokens('ipdb-token', 'global-token'),
    ['global-token', 'ipdb-token'],
  );
});

test('normalizes and deduplicates Lucky IPDB token candidates', () => {
  assert.deepEqual(resolveLuckyIpdbOpenTokens(' same-token ', 'same-token'), ['same-token']);
  assert.deepEqual(resolveLuckyIpdbOpenTokens('', ' global-token '), ['global-token']);
});
