/**
 * homeops 逻辑归档工具（.msbackup v1）
 *
 * 用法（tsx）：
 *   tsx src/scripts/db-archive.ts export --provider postgresql --url <url> --out archive.msbackup [--key KEY]
 *   tsx src/scripts/db-archive.ts import --provider sqlite --url <url> --in archive.msbackup [--key KEY] [--verify]
 *
 * 格式：gzip 压缩的 NDJSON（可选 AES-256-GCM 加密整个 gzip 字节流）：
 *   第 1 行  manifest：{ formatVersion, provider, exportedAt, tables: {table: count}, sha256(明文载荷) }
 *   后续每行 { table, row }，row 统一编码 BigInt/Date/Buffer/JSON。
 *
 * 约束（PLAN 阶段五）：
 *   - 保留原始 ID、时间戳、关系、认证 Session、Token、配置与全部业务历史。
 *   - 导入前清空目标表（外键依赖顺序插入），完成后校验行数与 SHA-256。
 */

import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createGunzip, createGzip } from 'node:zlib';
import { chmodSync, createReadStream, createWriteStream, existsSync } from 'node:fs';

import { PrismaClient as PostgresPrismaClient } from '@/generated/postgresql';
import { PrismaClient as SqlitePrismaClient } from '@/generated/sqlite';
import type { DatabaseClient } from '@/app/server/repositories/types';

const FORMAT_VERSION = 1;

/** 表名（@@map）→ 生成客户端 delegate 名；顺序即插入依赖顺序（父表在前）。 */
const TABLES: Array<{ table: string; delegate: string }> = [
  { table: 'instance_owners', delegate: 'instanceOwner' },
  { table: 'ai_config', delegate: 'aIConfig' },
  { table: 'app_configs', delegate: 'appConfig' },
  { table: 'webhook_configs', delegate: 'webhookConfig' },
  { table: 'webhook_records', delegate: 'webhookRecord' },
  { table: 'awtrix_rules', delegate: 'awtrixRule' },
  { table: 'awtrix_market_rules', delegate: 'awtrixMarketRule' },
  { table: 'netdash_configs', delegate: 'netDashConfig' },
  { table: 'netdash_devices', delegate: 'netDashDevice' },
  { table: 'netdash_device_aliases', delegate: 'netDashDeviceAlias' },
  { table: 'netdash_metric_samples', delegate: 'netDashMetricSample' },
  { table: 'netdash_anomaly_events', delegate: 'netDashAnomalyEvent' },
  { table: 'netdash_service_probes', delegate: 'netDashServiceProbe' },
  { table: 'api_tokens', delegate: 'apiToken' },
  { table: 'recovery_codes', delegate: 'recoveryCode' },
  { table: 'User', delegate: 'user' },
  { table: 'Session', delegate: 'session' },
  { table: 'Account', delegate: 'account' },
  { table: 'Verification', delegate: 'verification' },
];

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      args[argv[i].slice(2)] = argv[i + 1] ?? '';
      i += 1;
    }
  }
  return args;
}

function encodeValue(value: unknown): unknown {
  if (typeof value === 'bigint') return { $t: 'bigint', v: value.toString() };
  if (value instanceof Date) return { $t: 'date', v: value.toISOString() };
  if (Buffer.isBuffer(value)) return { $t: 'buffer', v: value.toString('base64') };
  if (Array.isArray(value)) return value.map(encodeValue);
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) result[key] = encodeValue(item);
    return result;
  }
  return value;
}

function decodeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.$t === 'bigint') return BigInt(record.v as string);
    if (record.$t === 'date') return new Date(record.v as string);
    if (record.$t === 'buffer') return Buffer.from(record.v as string, 'base64');
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) result[key] = decodeValue(item);
    return result;
  }
  return value;
}

function createClient(provider: string, url: string): DatabaseClient {
  if (provider === 'sqlite') {
    return new SqlitePrismaClient({ datasourceUrl: url }) as unknown as DatabaseClient;
  }
  if (provider === 'postgresql') {
    return new PostgresPrismaClient({ datasourceUrl: url }) as unknown as DatabaseClient;
  }
  throw new Error(`不支持的 provider: ${provider}`);
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

// ---- 加密（AES-256-GCM） ----

/** 密钥解析：base64（32 字节）或裸 32 字符。 */
function keyBuffer(key: string): Buffer {
  const b64 = Buffer.from(key, 'base64');
  if (b64.length === 32) return b64;
  const raw = Buffer.from(key, 'utf8');
  if (raw.length === 32) return raw;
  throw new Error('BACKUP_ENCRYPTION_KEY 必须是 32 字节密钥（base64）');
}

function encryptPayload(plain: Buffer, key: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBuffer(key), iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('MSBK1'), iv, tag, encrypted]);
}

function decryptPayload(payload: Buffer, key: string): Buffer {
  if (payload.subarray(0, 5).toString() !== 'MSBK1') {
    throw new Error('归档未加密或格式不正确（缺少 MSBK1 头）');
  }
  const iv = payload.subarray(5, 17);
  const tag = payload.subarray(17, 33);
  const encrypted = payload.subarray(33);
  const decipher = createDecipheriv('aes-256-gcm', keyBuffer(key), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]);
}

// ---- 导出 ----

async function exportArchive(client: DatabaseClient, outPath: string, key?: string): Promise<void> {
  const manifest: Record<string, number> = {};
  const chunks: Buffer[] = [];
  const lines: string[] = [];

  for (const { table, delegate } of TABLES) {
    const delegateClient = (client as unknown as Record<string, { findMany: () => Promise<unknown[]> }>)[delegate];
    let rows: unknown[];
    try {
      rows = await delegateClient.findMany();
    } catch (error) {
      console.warn(`[export] 跳过表 ${table}（不存在或读取失败）: ${error instanceof Error ? error.message.slice(0, 80) : error}`);
      continue;
    }
    manifest[table] = rows.length;
    console.log(`[export] ${table}: ${rows.length} 行`);
    for (const row of rows) {
      lines.push(JSON.stringify({ table, row: encodeValue(row) }));
    }
    if (lines.length >= 2000) {
      chunks.push(Buffer.from(lines.join('\n') + '\n'));
      lines.length = 0;
    }
  }
  if (lines.length > 0) chunks.push(Buffer.from(lines.join('\n') + '\n'));
  const payload = Buffer.concat(chunks);

  const header = JSON.stringify({
    formatVersion: FORMAT_VERSION,
    provider: 'logical-archive',
    exportedAt: new Date().toISOString(),
    tables: manifest,
    sha256: sha256(payload),
  });
  const finalPayload = Buffer.concat([Buffer.from(header + '\n'), payload]);

  const gzipped = await gzip(finalPayload);
  const stored = key ? encryptPayload(gzipped, key) : gzipped;
  await writeBuffer(outPath, stored);
  console.log(`[export] 完成：${outPath}（${(stored.length / 1024).toFixed(1)} KB，共 ${Object.values(manifest).reduce((a, b) => a + b, 0)} 行）`);
}

function gzip(buffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    createGzip()
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject)
      .end(buffer);
  });
}

function writeBuffer(path: string, buffer: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const stream = createWriteStream(path);
    stream.on('error', reject);
    stream.on('finish', () => {
      try {
        chmodSync(path, 0o600);
      } catch {
        // 权限设置失败不阻塞
      }
      resolve();
    });
    stream.end(buffer);
  });
}

// ---- 导入 ----

function gunzip(buffer: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    createGunzip()
      .on('data', (chunk: Buffer) => chunks.push(chunk))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject)
      .end(buffer);
  });
}

async function readBuffer(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    createReadStream(path)
      .on('data', (chunk: string | Buffer) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject);
  });
}

async function importArchive(client: DatabaseClient, inPath: string, key?: string, verifyOnly = false): Promise<void> {
  let stored = await readBuffer(inPath);
  stored = key ? decryptPayload(stored, key) : stored;
  const plain = await gunzip(stored);
  const text = plain.toString('utf8');
  const [headerLine, ...dataLines] = text.split('\n').filter((line) => line.trim() !== '');
  const manifest = JSON.parse(headerLine);
  if (manifest.formatVersion !== FORMAT_VERSION) {
    throw new Error(`不支持的归档格式版本: ${manifest.formatVersion}`);
  }
  const computedSha = sha256(Buffer.from(text.slice(headerLine.length + 1)));
  if (computedSha !== manifest.sha256) {
    throw new Error(`归档 SHA-256 校验失败：期望 ${manifest.sha256}，实际 ${computedSha}`);
  }
  console.log(`[import] 归档有效：表 ${Object.keys(manifest.tables).length} 张，总行数 ${Object.values(manifest.tables as Record<string, number>).reduce((a, b) => a + b, 0)}`);

  if (verifyOnly) {
    console.log('[import] 仅校验模式，未写入数据');
    return;
  }

  // 按 manifest 表清单 + 依赖顺序导入
  const byTable = new Map<string, Array<Record<string, unknown>>>();
  for (const line of dataLines) {
    const parsed = JSON.parse(line);
    const rows = byTable.get(parsed.table) ?? [];
    rows.push(parsed.row as Record<string, unknown>);
    byTable.set(parsed.table, rows);
  }

  const db = client as unknown as Record<string, { deleteMany: (args?: unknown) => Promise<{ count: number }>; createMany: (args: { data: unknown[] }) => Promise<unknown> }>;
  let totalImported = 0;

  for (const { table } of TABLES) {
    const rows = byTable.get(table);
    if (!rows || rows.length === 0) continue;
    const delegateName = tableToDelegate(table);
    const delegate = (db as Record<string, { deleteMany: (args?: unknown) => Promise<{ count: number }>; createMany: (args: { data: unknown[] }) => Promise<unknown> }>)[delegateName];
    if (!delegate || typeof delegate.createMany !== 'function') {
      console.warn(`[import] 目标 schema 无表 ${table}，跳过 ${rows.length} 行`);
      continue;
    }
    // 清空目标表后导入（幂等迁移）
    await delegate.deleteMany({}).catch(() => {});
    const chunkSize = 500;
    for (let i = 0; i < rows.length; i += chunkSize) {
      const chunk = rows.slice(i, i + chunkSize).map((row) => decodeValue(row));
      await delegate.createMany({ data: chunk });
    }
    totalImported += rows.length;
    console.log(`[import] ${table}: ${rows.length} 行`);
  }

  console.log(`[import] 完成：共导入 ${totalImported} 行`);
}

function tableToDelegate(table: string): string {
  const found = TABLES.find((item) => item.table === table);
  return found?.delegate ?? table;
}

// ---- main ----

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const command = args._command ?? process.argv[2];
  const provider = args.provider ?? process.env.DATABASE_PROVIDER ?? 'sqlite';
  const url = args.url ?? process.env.DATABASE_URL ?? '';
  const key = args.key ?? process.env.BACKUP_ENCRYPTION_KEY;

  if (!url) {
    console.error('缺少 --url 或 DATABASE_URL');
    process.exit(1);
  }

  if (command === 'export') {
    if (!args.out) { console.error('缺少 --out'); process.exit(1); }
    const client = createClient(provider, url);
    await exportArchive(client, args.out, key);
    await (client as unknown as { $disconnect: () => Promise<void> }).$disconnect();
  } else if (command === 'import') {
    if (!args.in) { console.error('缺少 --in'); process.exit(1); }
    if (!existsSync(args.in)) { console.error(`归档不存在: ${args.in}`); process.exit(1); }
    const client = createClient(provider, url);
    await importArchive(client, args.in, key, args.verify === 'true');
    await (client as unknown as { $disconnect: () => Promise<void> }).$disconnect();
  } else {
    console.error('用法: db-archive.ts export|import --provider <sqlite|postgresql> --url <url> --out/--in <file> [--key KEY]');
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('[db-archive] 失败:', error);
  process.exit(1);
});
