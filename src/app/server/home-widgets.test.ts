import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildAdGuardHomeWidget,
  buildKarakeepHomeWidget,
  buildMySpeedHomeWidget,
  buildNewApiHomeWidget,
  buildNotebookHomeWidget,
  buildOpenClawHomeWidget,
  buildOpenListHomeWidget,
  parseOpenListSettings,
  buildProbeHomeWidget,
  isProbeOnline,
  resolveMilocoBaseUrl,
  buildSurgeHomeWidget,
  buildUptimeRobotHomeWidget,
  getHomeWidgetManifest,
  HOME_WIDGET_OPTIONS,
  parseNewApiStatus,
} from '@/app/server/home-widgets.server';

test('Homepage Widget 注册表为每个选项提供独立模块清单', () => {
  const manifest = getHomeWidgetManifest();
  assert.deepEqual(manifest.map((widget) => widget.id), HOME_WIDGET_OPTIONS.map((widget) => widget.id));
  assert.equal(new Set(manifest.map((widget) => widget.id)).size, manifest.length);
  for (const widget of manifest) {
    assert.ok(widget.description);
    assert.ok(widget.agentInstructions);
    assert.equal(widget.version, 1);
    assert.ok(widget.sensitiveConfigKeys.every((key) => widget.configKeys.includes(key)));
  }
});

test('Homepage Uptime Widget 使用 UptimeRobot 状态和 30 天可用率', () => {
  const widget = buildUptimeRobotHomeWidget([
    { id: 1, name: 'api', url: 'https://api.example.com', status: 'up', uptimeRatio: 100 },
    { id: 2, name: 'sub2api', url: 'https://code.example.com', status: 'down', uptimeRatio: 98.4 },
  ]);

  assert.deepEqual(widget, {
    id: 'uptime',
    ok: true,
    stats: [
      { label: '在线', value: '1', tone: 'good' },
      { label: '离线', value: '1', tone: 'warning' },
      { label: '30 天', value: '99.20%', tone: 'good' },
      { label: '监控', value: '2' },
    ],
    error: null,
  });
});

test('Homepage Karakeep Widget 使用当前用户 API 统计', () => {
  const widget = buildKarakeepHomeWidget({
    numBookmarks: 1_234,
    numLists: 12,
    numTags: 89,
    numHighlights: 7,
  });

  assert.deepEqual(widget, {
    id: 'karakeep',
    ok: true,
    stats: [
      { label: '收藏', value: '1234' },
      { label: '列表', value: '12' },
      { label: '标签', value: '89' },
      { label: '高亮', value: '7' },
    ],
    error: null,
  });
});

test('Homepage Karakeep Widget 兼容 data 包装并保留零值', () => {
  const widget = buildKarakeepHomeWidget({
    data: {
      numBookmarks: 0,
      numLists: 0,
      numTags: 0,
      numHighlights: 0,
    },
  });

  assert.deepEqual(widget.stats.map((stat) => stat.value), ['0', '0', '0', '0']);
});

test('Homepage Karakeep Widget 不把缺失字段误报为零', () => {
  assert.throws(
    () => buildKarakeepHomeWidget({ numBookmarks: 3 }),
    /Karakeep 返回字段 numLists 无效/,
  );
});


test('Homepage AdGuard Widget 汇总查询量、拦截率与防护状态', () => {
  const widget = buildAdGuardHomeWidget({
    status: { protectionEnabled: true },
    stats: { numDnsQueries: 12345, numBlockedFiltering: 678, blockRate: 18.96 },
  });

  assert.deepEqual(widget.stats, [
    { label: '查询', value: '1.2万' },
    { label: '拦截', value: '678' },
    { label: '拦截率', value: '19.0%' },
    { label: '防护', value: '开启', tone: 'good' },
  ]);
  assert.equal(widget.error, null);
});

test('Homepage AdGuard Widget 在无数据时返回失败态', () => {
  const widget = buildAdGuardHomeWidget({ status: null, stats: null });

  assert.equal(widget.ok, false);
  assert.equal(widget.error, 'AdGuard 暂不可用');
});

test('Homepage OpenClaw Widget 展示网关在线状态与响应延迟', () => {
  const widget = buildOpenClawHomeWidget({
    gatewayOk: true,
    latencyMs: 24.4,
  });

  assert.deepEqual(widget.stats, [
    { label: '网关', value: '在线', tone: 'good' },
    { label: '响应', value: '24ms' },
  ]);
  assert.equal(widget.error, null);
});

test('Homepage OpenClaw Widget 在网关离线时给出警告态', () => {
  const widget = buildOpenClawHomeWidget({
    gatewayOk: false,
    latencyMs: null,
  });

  assert.deepEqual(widget.stats, [
    { label: '网关', value: '离线', tone: 'warning' },
    { label: '响应', value: '--' },
  ]);
});

test('Homepage MySpeed Widget 展示最近一次测速，并按达标线着色', () => {
  const now = Date.parse('2026-10-25T02:22:00.000Z');
  const widget = buildMySpeedHomeWidget([
    { ping: 40, download: 80.4, upload: 90, created: '2026-10-24T12:00:00.000Z' },
    { ping: 11, download: 1124.21, upload: 124.87, created: '2026-10-25T02:20:55.696Z' },
  ], { download: 930, upload: 125 }, now);

  assert.deepEqual(widget, {
    id: 'myspeed',
    ok: true,
    stats: [
      { label: '下行', value: '1124M', tone: 'good' },
      { label: '上行', value: '125M', tone: 'good' },
      { label: '延迟', value: '11ms', tone: 'normal' },
      { label: '测于', value: '1分' },
    ],
    error: null,
  });
});

test('Homepage MySpeed Widget 在速率低于达标线或延迟偏高时给出警告', () => {
  const widget = buildMySpeedHomeWidget([
    { ping: 62, download: 113.76, upload: 81.94, created: '2026-10-24T06:00:41.351Z' },
  ], { download: 930, upload: 125 }, Date.parse('2026-10-24T06:00:50.000Z'));

  assert.deepEqual(widget.stats.map((stat) => stat.tone ?? 'normal'), ['warning', 'warning', 'warning', 'normal']);
  assert.equal(widget.stats[0]?.value, '114M');
  assert.equal(widget.stats[1]?.value, '81.9M');
  assert.equal(widget.stats[3]?.value, '刚刚');
});

test('Homepage MySpeed Widget 在没有有效测速时返回失败态', () => {
  const empty = buildMySpeedHomeWidget([]);
  const failed = buildMySpeedHomeWidget([
    { ping: 0, download: 0, upload: 0, created: '2026-10-25T02:20:55.696Z' },
  ]);

  assert.equal(empty.ok, false);
  assert.equal(empty.error, '暂无测速记录');
  assert.equal(failed.ok, false);
  assert.equal(failed.error, '最近一次测速失败');
});

test('Homepage NewAPI Widget 展示版本、运行时长和注册开关', () => {
  const start = 1_700_000_000;
  const widget = buildNewApiHomeWidget(parseNewApiStatus({
    data: { version: 'v1.0.0-rc.46', start_time: start, register_enabled: true, system_name: 'GodAI' },
  }), start * 1000 + 2 * 86_400_000);

  assert.equal(widget.ok, true);
  assert.deepEqual(widget.stats.map((stat) => stat.value), ['v1.0.0-rc.46', '2天', '开放']);
  assert.equal(widget.stats[2]?.tone, 'good');
});

test('Homepage NewAPI Widget 在注册关闭时给出警告', () => {
  const widget = buildNewApiHomeWidget({ version: 'v1.2.0', startTime: null, registerEnabled: false });
  assert.equal(widget.stats[1]?.value, '--');
  assert.equal(widget.stats[2]?.value, '关闭');
  assert.equal(widget.stats[2]?.tone, 'warning');
  assert.equal(buildNewApiHomeWidget(null).ok, false);
});

test('Homepage OpenList Widget 只取版本首段，并把字符串开关显示出来', () => {
  const parsed = parseOpenListSettings({
    code: 200,
    data: {
      version: 'v4.2.6 (Commit: 2bdf16d) - Frontend: v4.2.6',
      allow_indexed: 'false',
      allow_mounted: 'true',
    },
  });
  const widget = buildOpenListHomeWidget(parsed);
  assert.deepEqual(widget.stats.map((stat) => [stat.label, stat.value, stat.tone ?? 'normal']), [
    ['版本', 'v4.2.6', 'normal'],
    ['索引', '关闭', 'normal'],
    ['挂载', '开启', 'good'],
  ]);
});

test('Homepage Open Notebook Widget 展示数据库、笔记和模型', () => {
  const widget = buildNotebookHomeWidget({
    version: '1.15.0',
    dbStatus: 'online',
    hasUpdate: true,
    notebooks: 0,
    models: 7,
  });
  assert.equal(widget.stats[0]?.tone, 'warning');
  assert.deepEqual(widget.stats.map((stat) => stat.value), ['1.15.0', '在线', '0', '7']);
  assert.equal(buildNotebookHomeWidget(null).error, 'Open Notebook 暂不可用');
});

test('Homepage Surge Widget 把接管模式译成中文，并在全局模式给出警告', () => {
  const widget = buildSurgeHomeWidget({ mode: 'global', upload: 1536, download: 0, devices: 12 });
  assert.equal(widget.stats[0]?.value, '全局');
  assert.equal(widget.stats[0]?.tone, 'warning');
  assert.equal(widget.stats[1]?.value, '1.5 KB/s');
  assert.equal(widget.stats[2]?.value, '0 B/s');
  assert.equal(widget.stats[3]?.value, '12');
  assert.equal(buildSurgeHomeWidget({ mode: 'rule', upload: null, download: null, devices: 3 }).stats[0]?.value, '规则');
  assert.equal(buildSurgeHomeWidget({ mode: 'unknown', upload: null, download: null, devices: 3 }).ok, false);
});

test('Homepage 探活 Widget 用状态和延迟表示在线或离线', () => {
  const online = buildProbeHomeWidget(true, 18.2);
  const offline = buildProbeHomeWidget(false, null);
  assert.equal(online.ok, true);
  assert.deepEqual(online.stats.map((stat) => stat.value), ['在线', '18ms']);
  assert.equal(online.stats[0]?.tone, 'good');
  assert.deepEqual(offline.stats.map((stat) => stat.value), ['离线', '--']);
  assert.equal(offline.stats[0]?.tone, 'warning');
  assert.equal(isProbeOnline(200), true);
  assert.equal(isProbeOnline(302), true);
  assert.equal(isProbeOnline(401), true);
  assert.equal(isProbeOnline(403), true);
  assert.equal(isProbeOnline(404), false);
  assert.equal(isProbeOnline(502), false);
});

test('Miloco 地址优先用卡片 origin，避免环境里的旧地址', () => {
  assert.equal(resolveMilocoBaseUrl('http://10.23.42.11:1810', 'http://127.0.0.1:1810'), 'http://10.23.42.11:1810');
  assert.equal(resolveMilocoBaseUrl(undefined, 'http://10.23.42.11:1810/'), 'http://10.23.42.11:1810');
  assert.equal(resolveMilocoBaseUrl('  ', ''), '');
});
