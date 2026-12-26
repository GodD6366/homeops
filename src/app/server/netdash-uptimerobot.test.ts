import assert from 'node:assert/strict';
import test from 'node:test';

import { UptimeRobotClient } from '@/app/server/netdash-uptimerobot.server';

test('UptimeRobotClient 优先读取 API v2 并映射状态', async () => {
  const client = new UptimeRobotClient({
    apiKey: 'secret',
    statusPageUrl: 'https://stats.uptimerobot.com/example',
    fetcher: async (input, init) => {
      assert.equal(String(input), 'https://api.uptimerobot.com/v2/getMonitors');
      assert.equal(init?.method, 'POST');
      assert.match(String(init?.body), /api_key=secret/);
      return Response.json({
        stat: 'ok',
        monitors: [
          { id: 1, friendly_name: 'api', url: 'https://api.example.com', status: 2, custom_uptime_ratio: '99.987' },
          { id: 2, friendly_name: 'sub2api', url: 'https://code.example.com', status: 9, custom_uptime_ratio: '98.500' },
        ],
      });
    },
  });

  const snapshot = await client.getSnapshot(123);
  assert.equal(snapshot.source, 'api-v2');
  assert.equal(snapshot.fetchedAt, 123);
  assert.deepEqual(snapshot.monitors.map((monitor) => monitor.status), ['up', 'down']);
  assert.deepEqual(snapshot.monitors.map((monitor) => monitor.uptimeRatio), [99.987, 98.5]);
});

test('UptimeRobotClient 在 API 失败时降级到公开状态页', async () => {
  let requests = 0;
  const client = new UptimeRobotClient({
    apiKey: 'secret',
    statusPageUrl: 'https://stats.uptimerobot.com/demoStatus/',
    fetcher: async (input) => {
      requests += 1;
      if (requests === 1) return new Response('unavailable', { status: 503 });
      assert.equal(String(input), 'https://stats.uptimerobot.com/api/getMonitorList/demoStatus');
      return Response.json({
        status: 'ok',
        data: [
          { monitorId: 11, name: 'api', statusClass: 'success', '30dRatio': { ratio: '100.000' } },
          { monitorId: 12, name: 'sub2api', statusClass: 'danger', '30dRatio': { ratio: '97.250' } },
        ],
      });
    },
  });

  const snapshot = await client.getSnapshot();
  assert.equal(snapshot.source, 'public-status-page');
  assert.match(snapshot.warning ?? '', /HTTP 503/);
  assert.deepEqual(snapshot.monitors.map((monitor) => monitor.status), ['up', 'down']);
  assert.deepEqual(snapshot.monitors.map((monitor) => monitor.uptimeRatio), [100, 97.25]);
});
