import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

/**
 * 两套 Prisma schema 的 parity 测试：
 * - 模型、字段、关系、索引、映射完全一致；
 * - 只使用两个 provider 的公共能力（禁止 dbgenerated、@db. 原生类型等）。
 */

const ROOT = resolve(process.cwd());
const SQLITE_SCHEMA = resolve(ROOT, 'prisma/sqlite/schema.prisma');
const POSTGRESQL_SCHEMA = resolve(ROOT, 'prisma/postgresql/schema.prisma');

type BlockMap = Map<string, string>;

function extractModelBlocks(content: string): BlockMap {
  const blocks: BlockMap = new Map();
  const lines = content.split('\n');
  let current: string | null = null;
  let buffer: string[] = [];
  for (const line of lines) {
    const match = /^(model|enum)\s+(\w+)\s*\{/.exec(line);
    if (match) {
      current = match[2];
      buffer = [line];
      continue;
    }
    if (current !== null) {
      buffer.push(line);
      if (/^\}/.test(line.trim())) {
        blocks.set(current, buffer.join('\n'));
        current = null;
      }
    }
  }
  return blocks;
}

function extractDatasourceProvider(content: string): string {
  const match = /^\s*provider\s*=\s*"(sqlite|postgresql)"/m.exec(content);
  assert.ok(match, 'schema 必须包含 datasource provider');
  return match[1];
}

test('sqlite 与 postgresql schema 的模型完全一致', () => {
  const sqlite = readFileSync(SQLITE_SCHEMA, 'utf8');
  const postgresql = readFileSync(POSTGRESQL_SCHEMA, 'utf8');

  const sqliteBlocks = extractModelBlocks(sqlite);
  const postgresqlBlocks = extractModelBlocks(postgresql);

  assert.deepEqual(
    [...sqliteBlocks.keys()].sort(),
    [...postgresqlBlocks.keys()].sort(),
    '两套 schema 的模型/枚举集合必须一致',
  );

  for (const [name, block] of sqliteBlocks) {
    assert.equal(
      postgresqlBlocks.get(name),
      block,
      `模型 ${name} 在 sqlite 与 postgresql 两套 schema 中必须逐字节一致（只允许 provider 专属能力差异，但模型部分不允许）`,
    );
  }
});

test('模型部分只使用两 provider 的公共能力', () => {
  for (const schemaPath of [SQLITE_SCHEMA, POSTGRESQL_SCHEMA]) {
    const blocks = extractModelBlocks(readFileSync(schemaPath, 'utf8'));
    for (const [name, block] of blocks) {
      assert.ok(
        !/dbgenerated/.test(block),
        `${name} 禁止使用 dbgenerated（业务时间由应用写入毫秒 BigInt 默认值）`,
      );
      assert.ok(
        !/@db\./.test(block),
        `${name} 禁止使用 @db. 原生类型/扩展（两套 provider 公共能力之外）`,
      );
    }
  }
});

test('sqlite schema 的 datasource provider 正确', () => {
  assert.equal(extractDatasourceProvider(readFileSync(SQLITE_SCHEMA, 'utf8')), 'sqlite');
  assert.equal(extractDatasourceProvider(readFileSync(POSTGRESQL_SCHEMA, 'utf8')), 'postgresql');
});
