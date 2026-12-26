import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { PrismaClient as PostgresPrismaClient } from '@/generated/postgresql';
import { PrismaClient as SqlitePrismaClient } from '@/generated/sqlite';

import { configureSqlitePragmas, resolveDatabaseProvider } from '@/app/server/database';
import { createRepositories } from '@/app/server/repositories';
import { generateApiToken } from '@/app/server/repositories/api-token.repository';
import { checkPermission } from '@/app/server/auth/guard.server';
import type { AuthContext } from '@/app/server/auth/guard.server';
import { hashPassword } from '@/app/server/auth/password.server';
import type { DatabaseClient } from '@/app/server/repositories/types';

/**
 * Repository 行为集成测试：同一套测试运行在 SQLite 临时库与 PostgreSQL 测试服务上。
 *
 * - SQLite：临时目录 + migrate deploy（默认，npm test 也会执行）。
 * - PostgreSQL：需要显式设置 DATABASE_PROVIDER=postgresql 且 DATABASE_URL 指向测试库
 *   （npm run test:integration:postgresql）；未配置时跳过。
 */

const ROOT = resolve(process.cwd());
const provider = resolveDatabaseProvider();

function runPrismaMigrate(url: string, schemaPath: string): void {
  execFileSync(
    process.execPath,
    [resolve(ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', schemaPath],
    {
      env: { ...process.env, DATABASE_URL: url },
      stdio: 'pipe',
    },
  );
}

let db: DatabaseClient;
let dispose: () => void = () => {};

before(async () => {
  if (provider === 'sqlite') {
    const dir = mkdtempSync(join(tmpdir(), 'homeops-repo-test-'));
    const databasePath = join(dir, 'test.db');
    closeSync(openSync(databasePath, 'w'));
    const url = `file:${databasePath}`;
    runPrismaMigrate(url, resolve(ROOT, 'prisma/sqlite/schema.prisma'));
    const client = new SqlitePrismaClient({ datasourceUrl: url });
    await client.$connect();
    await configureSqlitePragmas(client);
    db = client as unknown as DatabaseClient;
    dispose = () => {
      void client.$disconnect();
      rmSync(dir, { recursive: true, force: true });
    };
    return;
  }

  const url = (process.env.DATABASE_URL ?? '').trim();
  assert.ok(url, 'test:integration:postgresql 必须显式设置 DATABASE_URL（指向测试库）');
  runPrismaMigrate(url, resolve(ROOT, 'prisma/postgresql/schema.prisma'));
  const client = new PostgresPrismaClient({ datasourceUrl: url });
  await client.$connect();
  db = client as unknown as DatabaseClient;
  dispose = () => {
    void client.$disconnect();
  };
});

after(() => {
  dispose();
});

const repos = () => createRepositories(db);
const N1 = BigInt(1_700_000_000_000);
const N2 = BigInt(1_700_000_000_060);

async function cleanupTables(): Promise<void> {
  await db.aiUsageHourlyStat.deleteMany({});
  await db.aiUsageDailyStat.deleteMany({});
  await db.aiUsagePlatformDailyStat.deleteMany({});
  await db.aiUsageAccountDailyStat.deleteMany({});
  await db.aiUsageModelDailyStat.deleteMany({});
  await db.aiUsageKeyPolicy.deleteMany({});
  await db.appConfig.deleteMany({});
  await db.aIConfig.deleteMany({});
  await db.instanceOwner.deleteMany({});
  await db.webhookRecord.deleteMany({});
  await db.webhookConfig.deleteMany({});
  await db.awtrixRule.deleteMany({});
  await db.awtrixMarketRule.deleteMany({});
  await db.netDashConfig.deleteMany({});
  await db.netDashDevice.deleteMany({});
  await db.netDashDeviceAlias.deleteMany({});
  await db.netDashMetricSample.deleteMany({});
  await db.netDashAnomalyEvent.deleteMany({});
  await db.netDashServiceProbe.deleteMany({});
}

test('AppConfig JSON 读写往返', async () => {
  await cleanupTables();
  const r = repos();
  assert.equal(await r.appConfig.getJson('missing'), null);

  await r.appConfig.upsertJson('demo', { env: { key: 'value' }, features: { on: true } });
  assert.deepEqual(await r.appConfig.getJson('demo'), { env: { key: 'value' }, features: { on: true } });

  await r.appConfig.upsertJson('demo', { env: { key: 'new' } });
  assert.deepEqual(await r.appConfig.getJson('demo'), { env: { key: 'new' } });
});

test('AI 用量历史快照：数据源隔离、完结覆盖与遗留行认领', async () => {
  await cleanupTables();
  const r = repos();
  const sourceA = 'source-a';
  const sourceB = 'source-b';

  await r.aiUsage.upsertDailyStats(sourceA, [
    { keyId: 1, day: '2026-09-20', requests: 10, tokens: BigInt(1000), cost: 1.5 },
    { keyId: 1, day: '2026-09-21', requests: 20, tokens: BigInt(2000), cost: 2.5 },
    { keyId: 2, day: '2026-09-21', requests: 5, tokens: BigInt(500), cost: 0.5 },
  ]);
  // 同一 (sourceId, keyId, day) 以最新快照覆盖
  await r.aiUsage.upsertDailyStats(sourceA, [
    { keyId: 1, day: '2026-09-21', requests: 21, tokens: BigInt(2100), cost: 2.6 },
  ]);
  // 另一数据源的同号 Key 不冲突、不串数据
  await r.aiUsage.upsertDailyStats(sourceB, [
    { keyId: 1, day: '2026-09-21', requests: 99, tokens: BigInt(9900), cost: 9.9 },
  ]);

  const sourceARows = await r.aiUsage.listDailyStatsSince(sourceA, '2026-09-01');
  assert.deepEqual(sourceARows.map((row) => [row.day, row.keyId, row.requests, Number(row.tokens)]), [
    ['2026-09-20', 1, 10, 1000],
    ['2026-09-21', 1, 21, 2100],
    ['2026-09-21', 2, 5, 500],
  ]);
  assert.deepEqual(
    (await r.aiUsage.listDailyStatsSince(sourceB, '2026-09-01')).map((row) => row.requests),
    [99],
  );
  assert.deepEqual(await r.aiUsage.listDailyStatsSince(sourceA, '2026-09-22'), []);

  // 迁移前的遗留行（sourceId=''）：缺失日期兜底，冲突日期以正式行为准
  await db.aiUsageDailyStat.create({
    data: { sourceId: '', keyId: 1, day: '2026-09-19', requests: 5, tokens: BigInt(500), cost: 0.5, updatedAt: N1 },
  });
  await db.aiUsageDailyStat.create({
    data: { sourceId: '', keyId: 1, day: '2026-09-21', requests: 1, tokens: BigInt(1), cost: 0.1, updatedAt: N1 },
  });
  const merged = await r.aiUsage.listDailyStatsSince(sourceA, '2026-09-01');
  assert.deepEqual(merged.map((row) => [row.day, row.requests]), [
    ['2026-09-19', 5],
    ['2026-09-20', 10],
    ['2026-09-21', 21],
    ['2026-09-21', 5],
  ]);

  // 认领后：无冲突的遗留行转正，冲突遗留行删除，结果不变
  assert.equal(await r.aiUsage.claimLegacyDailyStats(sourceA), 1);
  assert.equal(await r.aiUsage.claimLegacyDailyStats(sourceA), 0);
  const claimed = await r.aiUsage.listDailyStatsSince(sourceA, '2026-09-01');
  assert.deepEqual(claimed.map((row) => [row.day, row.keyId, row.requests]), [
    ['2026-09-19', 1, 5],
    ['2026-09-20', 1, 10],
    ['2026-09-21', 1, 21],
    ['2026-09-21', 2, 5],
  ]);
});

test('AI 用量小时/平台/账号/模型快照读写与幂等覆盖', async () => {
  await cleanupTables();
  const r = repos();
  const sourceId = 'source-hours';

  await r.aiUsage.upsertHourlyStats(sourceId, [
    { keyId: 7, bucket: '2026-09-22 09:00', requests: 3, tokens: BigInt(300), cost: 0.3 },
    { keyId: 7, bucket: '2026-09-22 10:00', requests: 4, tokens: BigInt(400), cost: 0.4 },
  ]);
  await r.aiUsage.upsertHourlyStats(sourceId, [
    { keyId: 7, bucket: '2026-09-22 10:00', requests: 5, tokens: BigInt(500), cost: 0.5 },
  ]);
  assert.deepEqual(
    (await r.aiUsage.listHourlyStatsSince(sourceId, '2026-09-22 00:00')).map((row) => [row.bucket, row.requests, Number(row.tokens)]),
    [['2026-09-22 09:00', 3, 300], ['2026-09-22 10:00', 5, 500]],
  );
  assert.deepEqual(await r.aiUsage.listHourlyStatsSince(sourceId, '2026-09-23 00:00'), []);

  await r.aiUsage.upsertPlatformDailyStats(sourceId, [
    { day: '2026-09-21', requests: 100, tokens: BigInt(10_000), cost: 10 },
  ]);
  await r.aiUsage.upsertPlatformDailyStats(sourceId, [
    { day: '2026-09-21', requests: 120, tokens: BigInt(12_000), cost: 12 },
  ]);
  await r.aiUsage.upsertPlatformDailyStats('other-source', [
    { day: '2026-09-21', requests: 1, tokens: BigInt(1), cost: 0.1 },
  ]);
  assert.deepEqual(
    (await r.aiUsage.listPlatformDailyStatsSince(sourceId, '2026-09-01')).map((row) => [row.day, row.requests]),
    [['2026-09-21', 120]],
  );

  await r.aiUsage.upsertAccountDailyStats(sourceId, [
    { accountId: 14, day: '2026-09-21', requests: 9, tokens: BigInt(900), cost: 0.9, actualCost: 0.8, userCost: 0.7 },
  ]);
  await r.aiUsage.upsertAccountDailyStats(sourceId, [
    { accountId: 14, day: '2026-09-21', requests: 10, tokens: BigInt(1000), cost: 1, actualCost: 0.95, userCost: 0.9 },
    { accountId: 20, day: '2026-09-21', requests: 2, tokens: BigInt(200), cost: 0.2, actualCost: 0.2, userCost: 0.2 },
  ]);
  const accounts = await r.aiUsage.listAccountDailyStatsSince(sourceId, '2026-09-01');
  assert.deepEqual(accounts.map((row) => [row.accountId, row.requests, row.actualCost, row.userCost]), [
    [14, 10, 0.95, 0.9],
    [20, 2, 0.2, 0.2],
  ]);

  await r.aiUsage.upsertModelDailyStats(sourceId, [
    {
      day: '2026-09-21', model: 'gpt-5.6-sol', requests: 4,
      inputTokens: BigInt(40), outputTokens: BigInt(4), cacheCreationTokens: BigInt(0), cacheReadTokens: BigInt(8),
      totalTokens: BigInt(52), cost: 0.5, actualCost: 0.45,
    },
  ]);
  await r.aiUsage.upsertModelDailyStats(sourceId, [
    {
      day: '2026-09-21', model: 'gpt-5.6-sol', requests: 6,
      inputTokens: BigInt(60), outputTokens: BigInt(6), cacheCreationTokens: BigInt(0), cacheReadTokens: BigInt(12),
      totalTokens: BigInt(78), cost: 0.7, actualCost: 0.65,
    },
  ]);
  const models = await r.aiUsage.listModelDailyStatsSince(sourceId, '2026-09-01');
  assert.deepEqual(models.map((row) => [row.day, row.model, row.requests, Number(row.totalTokens), row.actualCost]), [
    ['2026-09-21', 'gpt-5.6-sol', 6, 78, 0.65],
  ]);
});

test('AIConfig 单行 ensure/update 由应用写入时间戳并加密密钥', async (t) => {
  const previous = process.env.CONFIG_ENCRYPTION_KEY;
  process.env.CONFIG_ENCRYPTION_KEY = 'test:' + randomBytes(32).toString('base64');
  t.after(() => {
    if (previous === undefined) delete process.env.CONFIG_ENCRYPTION_KEY;
    else process.env.CONFIG_ENCRYPTION_KEY = previous;
  });
  await cleanupTables();
  const r = repos();
  const row = await r.aiConfig.ensureRow();
  assert.equal(row.id, 1);
  assert.ok(row.updatedAt > BigInt(0));

  await r.aiConfig.updateFirst({ apiKey: 'sk-test', embeddingModel: 'text-embedding-test' });
  assert.match((await db.aIConfig.findFirst())?.apiKey ?? '', /^enc:v1:/);
  const updated = await r.aiConfig.findFirst();
  assert.equal(updated?.apiKey, 'sk-test');
  assert.equal(updated?.embeddingModel, 'text-embedding-test');
  assert.ok((updated?.updatedAt ?? BigInt(0)) >= row.updatedAt);
});

test('InstanceOwner 固定主键单例与并发抢注', async () => {
  await cleanupTables();
  const r = repos();
  assert.equal(await r.instanceOwner.countOwners(), 0);

  const owner = await r.instanceOwner.createOwner({ username: 'owner', passwordHash: 'hash-a' });
  assert.equal(owner.id, 1);
  assert.equal(await r.instanceOwner.countOwners(), 1);

  // 并发抢注：只有一个成功，其余必须抛错
  const attempts = await Promise.allSettled([
    r.instanceOwner.createOwner({ username: 'b1', passwordHash: 'h' }),
    r.instanceOwner.createOwner({ username: 'b2', passwordHash: 'h' }),
  ]);
  const fulfilled = attempts.filter((a) => a.status === 'fulfilled');
  const rejected = attempts.filter((a) => a.status === 'rejected');
  assert.equal(fulfilled.length, 0, '已有 OWNER 后并发 createOwner 必须全部失败');
  assert.equal(rejected.length, 2);

  await r.instanceOwner.updateOwnerPassword('hash-b');
  const afterUpdate = await r.instanceOwner.getOwner();
  assert.equal(afterUpdate?.passwordHash, 'hash-b');
  assert.equal(afterUpdate?.username, 'owner');
});

test('Webhook 配置与记录', async () => {
  await cleanupTables();
  const r = repos();
  await r.webhook.upsertConfig('message', { model: 'fast', enabled: true });
  await r.webhook.upsertConfig('message', { enabled: false });
  const config = await r.webhook.findConfigByType('message');
  assert.equal(config?.model, 'fast');
  assert.equal(config?.enabled, false);

  await r.webhook.createRecord({ type: 'message', model: 'fast', status: 200, request: '{}' });
  await r.webhook.createRecord({ type: 'speedtest', status: 500 });
  const all = await r.webhook.listRecords({ take: 10 });
  assert.equal(all.length, 2);
  const byType = await r.webhook.listRecords({ type: 'message', take: 10 });
  assert.equal(byType.length, 1);
  assert.ok(byType[0].createdAt > BigInt(0));

  const deleted = await r.webhook.deleteRecords('message');
  assert.equal(deleted.count, 1);
  assert.equal((await r.webhook.listRecords({ take: 10 })).length, 1);
});

test('AWTRIX 规则 CRUD 与定时回写', async () => {
  await cleanupTables();
  const r = repos();
  const rule = await r.awtrix.createRule({
    name: '测试规则',
    enabled: true,
    triggerType: 'schedule',
    schedule: '*/5 * * * *',
    payload: '{"text":"hi"}',
    nextRunAt: N1,
  });
  assert.equal(rule.webhookToken, null);
  assert.ok(rule.createdAt > BigInt(0));

  await r.awtrix.updateRuleRunResult(rule.id, { lastRunAt: N2, lastStatus: 200, lastError: null, nextRunAt: N1 });
  const updated = await r.awtrix.findRuleById(rule.id);
  assert.equal(updated?.lastStatus, 200);
  assert.ok((updated?.updatedAt ?? BigInt(0)) >= rule.updatedAt);

  const webhookRule = await r.awtrix.createRule({
    name: 'Webhook 规则',
    enabled: true,
    triggerType: 'webhook',
    webhookToken: 'tok-1',
    payload: '{"text":"hi"}',
  });
  assert.equal((await r.awtrix.findRuleByWebhookToken('tok-1'))?.id, webhookRule.id);
  assert.equal((await r.awtrix.listEnabledScheduledRules()).length, 1);

  assert.equal(await r.awtrix.deleteRule(rule.id), true);
  assert.equal(await r.awtrix.deleteRule(rule.id), false);

  const market = await r.awtrix.listMarketRules(['sse', 'nasdaq']);
  assert.deepEqual(market.map((m) => m.index).sort(), ['nasdaq', 'sse']);
  await r.awtrix.upsertMarketRule('sse', false);
  const sse = (await r.awtrix.listMarketRules(['sse']))[0];
  assert.equal(sse.enabled, false);
});

test('NetDash 配置与设备快照', async () => {
  await cleanupTables();
  const r = repos();
  await r.netdash.upsertConfigJson('anomaly-rules', { enabledRules: { a: true } });
  assert.deepEqual(await r.netdash.getConfigJson('anomaly-rules'), { enabledRules: { a: true } });

  const now = BigInt(Date.now());
  await r.netdash.upsertDeviceSightings(
    [
      { deviceKey: 'aa:bb', mac: 'aa:bb:cc:dd:ee:ff', name: 'iPhone', ipAddress: '10.23.42.2', vendor: 'Apple', seenOnIKuai: true, seenOnSurge: false, managed: null, actuallyManaged: null },
      { deviceKey: 'cc:dd', mac: 'cc:dd:ee:ff:00:11', name: '未知设备', ipAddress: '10.23.42.3', vendor: '', seenOnIKuai: true, seenOnSurge: false, managed: true, actuallyManaged: true },
    ],
    now,
  );
  const second = now + BigInt(60_000);
  // 第二次上报：未知设备应保留旧名，已有设备更新 lastSeenAt
  await r.netdash.upsertDeviceSightings(
    [
      { deviceKey: 'aa:bb', mac: 'aa:bb:cc:dd:ee:ff', name: 'iPhone', ipAddress: '10.23.42.2', vendor: 'Apple', seenOnIKuai: true, seenOnSurge: true, managed: null, actuallyManaged: null },
      { deviceKey: 'cc:dd', mac: '', name: '', ipAddress: '', vendor: '', seenOnIKuai: true, seenOnSurge: false, managed: null, actuallyManaged: null },
    ],
    second,
  );
  const devices = await r.netdash.findDevicesByKeys(['aa:bb', 'cc:dd']);
  const iphone = devices.find((d) => d.deviceKey === 'aa:bb');
  assert.equal(iphone?.lastSeenAt, second);
  assert.equal(iphone?.seenSurge, true);
  const unknown = devices.find((d) => d.deviceKey === 'cc:dd');
  assert.equal(unknown?.name, '未命名设备');
  assert.equal(unknown?.managed, true, '缺失 managed 不应覆盖已有值');

  assert.equal(await r.netdash.renameDevice('aa:bb', '我的 iPhone'), true);
  assert.equal(await r.netdash.renameDevice('missing', 'x'), false);
  const aliases = await r.netdash.findAliasesByKeys(['aa:bb']);
  assert.equal(aliases[0]?.name, '我的 iPhone');
});

test('NetDash 时序采样去重', async () => {
  await cleanupTables();
  const r = repos();
  await r.netdash.createMetricSamples([
    { series: 'ikuai.cpu', sampleAt: N1, value: 10 },
    { series: 'ikuai.cpu', sampleAt: N1, value: 10 }, // 同批次重复应去重
  ]);
  await r.netdash.createMetricSamples([{ series: 'ikuai.cpu', sampleAt: N1, value: 10 }]); // 跨批次重复应去重
  await r.netdash.createMetricSamples([{ series: 'ikuai.cpu', sampleAt: N2, value: 20 }]);
  const rows = await r.netdash.listMetricSamplesSince(N1);
  assert.equal(rows.length, 2);
  await r.netdash.deleteMetricSamplesOlderThan(N2);
  assert.equal((await r.netdash.listMetricSamplesSince(N1)).length, 1);
});

test('NetDash 异常事件历史', async () => {
  await cleanupTables();
  const r = repos();
  await r.netdash.createAnomalyEvent({
    ruleId: 'r1', service: 'ikuai', severity: 'critical', title: '断线', evidence: 'x',
    entity: '', startedAt: N1, lastSeenAt: N1, occurrences: 1,
  });
  const open = await r.netdash.listOpenAnomalyEvents();
  assert.equal(open.length, 1);
  assert.equal(open[0].notificationAttemptedAt, null);
  assert.equal(open[0].notifiedAt, null);
  assert.equal((await r.netdash.findPreviousClosedAnomaly('r1', ''))?.occurrences ?? 0, 0);

  const pending = await r.netdash.listPendingCriticalAnomalyNotifications(N1);
  assert.equal(pending.length, 1);
  assert.equal(await r.netdash.claimAnomalyNotification(open[0].id, N2, N1), true);
  assert.equal(await r.netdash.claimAnomalyNotification(open[0].id, N2, N1), false);
  assert.equal((await r.netdash.listPendingCriticalAnomalyNotifications(N1)).length, 0);
  await r.netdash.markAnomalyNotificationsSent([open[0].id], N2);
  assert.equal((await r.netdash.listOpenAnomalyEvents())[0].notifiedAt, N2);

  await r.netdash.updateAnomalyEvent(open[0].id, { endedAt: N2, lastSeenAt: N2 });
  assert.equal((await r.netdash.listOpenAnomalyEvents()).length, 0);
  assert.equal((await r.netdash.findPreviousClosedAnomaly('r1', ''))?.occurrences, 1);
  assert.equal((await r.netdash.listRecentAnomalyEvents(10)).length, 1);
});

test('NetDash 网络服务探测', async () => {
  await cleanupTables();
  const r = repos();
  await r.netdash.createServiceProbes([
    { serviceId: 'google', timestamp: N1, ok: true, status: 204, dnsMs: 1, httpsMs: 2, totalMs: 3, address: '1.1.1.1', error: null },
  ]);
  const rows = await r.netdash.listServiceProbesSince(N1);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].totalMs, 3);
  await r.netdash.deleteServiceProbesOlderThan(N2);
  assert.equal((await r.netdash.listServiceProbesSince(N1)).length, 0);
});

test('认证：用户名+密码用户创建与查询', async () => {
  await cleanupTables();
  const r = repos();
  const user = await r.auth.createUserWithPassword({
    username: 'owner',
    email: 'owner@local.invalid',
    passwordHash: 'scrypt-hash',
  });
  assert.ok(user.id.length > 0);
  assert.equal((await r.auth.getUserByUsername('owner'))?.email, 'owner@local.invalid');
  assert.equal(await r.auth.countUsers(), 1);
  // credential Account 行与 Better Auth 登录约定一致
  const account = await db.account.findFirst({ where: { userId: user.id } });
  assert.equal(account?.providerId, 'credential');
  assert.equal(account?.accountId, user.id);
  assert.equal(account?.password, 'scrypt-hash');
  // 删除用户级联清理
  await r.auth.deleteUser(user.id);
  assert.equal(await r.auth.countUsers(), 0);
  assert.equal(await db.account.count({ where: { userId: user.id } }), 0);
});

test('API Token：只存哈希、前缀校验、吊销与过期', async () => {
  await cleanupTables();
  const r = repos();
  const { token, prefix, tokenHash } = generateApiToken();
  assert.ok(token.startsWith('mst_'));

  const record = await r.apiToken.create({
    name: 'ci 脚本',
    prefix,
    tokenHash,
    scopes: ['backup:read'],
  });
  assert.equal(record.prefix, prefix);

  // 校验通过
  const verified = await r.apiToken.verifyByToken(token);
  assert.equal(verified?.name, 'ci 脚本');
  assert.deepEqual(verified?.scopes, ['backup:read']);
  // 返回的记录不含 tokenHash
  assert.ok(!('tokenHash' in (verified ?? {})));

  // 错误 token 校验失败
  const wrongToken = token.slice(0, -1) + (token.endsWith('x') ? 'y' : 'x');
  assert.equal(await r.apiToken.verifyByToken(wrongToken), null);
  // 无前缀 token 校验失败
  assert.equal(await r.apiToken.verifyByToken('not-a-token'), null);

  // 吊销后校验失败
  assert.equal(await r.apiToken.revoke(record.id), true);
  assert.equal(await r.apiToken.revoke(record.id), false);
  assert.equal(await r.apiToken.verifyByToken(token), null);
  assert.equal((await r.apiToken.listActive()).length, 0);

  // 过期 token 校验失败
  const expiredToken = generateApiToken();
  const expired = await r.apiToken.create({
    name: '过期',
    prefix: expiredToken.prefix,
    tokenHash: expiredToken.tokenHash,
    scopes: [],
    expiresAt: BigInt(Date.now() - 1000),
  });
  assert.equal(await r.apiToken.verifyByToken(expiredToken.token), null);
  assert.equal(expired.revokedAt, null);
});

test('恢复码：只存哈希、单次使用', async () => {
  await cleanupTables();
  const r = repos();
  const codeHash = await hashPassword('recovery-plain');
  const record = await r.recoveryCode.create(codeHash);

  const active = await r.recoveryCode.findActiveByHash(codeHash);
  assert.equal(active?.id, record.id);
  assert.equal(await r.recoveryCode.findActiveByHash('wrong-hash'), null);

  await r.recoveryCode.markUsed(record.id);
  assert.equal(await r.recoveryCode.findActiveByHash(codeHash), null, '恢复码单次使用后失效');
});

test('权限守卫：OWNER 全量，Bearer scopes 交集', async () => {
  await cleanupTables();
  const r = repos();
  await r.instanceOwner.createOwner({ username: 'owner', passwordHash: 'h' });

  const ownerCtx: AuthContext = { authenticated: true, principal: 'session', userId: 'u1', username: 'owner', isOwner: true, scopes: ['*'] };
  assert.equal(checkPermission(ownerCtx, ['admin:features']).ok, true);

  const normalCtx: AuthContext = { authenticated: true, principal: 'session', userId: 'u2', username: 'guest', isOwner: false, scopes: [] };
  assert.equal(checkPermission(normalCtx, ['netdash:read']).ok, false);

  const bearerCtx: AuthContext = { authenticated: true, principal: 'bearer', userId: null, username: null, isOwner: false, scopes: ['netdash:read', 'backup:read'] };
  assert.equal(checkPermission(bearerCtx, ['netdash:read']).ok, true);
  assert.equal(checkPermission(bearerCtx, ['netdash:read', 'admin:settings']).ok, false);

  const anonymous: AuthContext = { authenticated: false, principal: 'none', userId: null, username: null, isOwner: false, scopes: [] };
  assert.equal(checkPermission(anonymous, ['netdash:read']).ok, false);
});
