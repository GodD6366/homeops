import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { getCapabilityRegistry } from '@/app/server/capabilities';
import { HOMEOPS_SKILL_MODULES, HOMEOPS_SKILL_NAME } from '@/app/server/homeops-installer/skill-catalog';

const SKILLS_ROOT = join(process.cwd(), 'skills');

async function readSkill(): Promise<string> {
  return readFile(join(SKILLS_ROOT, HOMEOPS_SKILL_NAME, 'SKILL.md'), 'utf8');
}

test('只安装一个 skill，模块目录与能力目录一一对应', async () => {
  const entries = await readdir(SKILLS_ROOT, { withFileTypes: true });
  const dirs = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  assert.deepEqual(dirs, [HOMEOPS_SKILL_NAME]);

  const registry = getCapabilityRegistry();
  const text = await readSkill();
  for (const entry of HOMEOPS_SKILL_MODULES) {
    assert.ok(text.includes(`### ${entry.domain} — `), `${entry.domain}: SKILL.md 缺少模块小节`);
    const permissions = registry.list().filter(item => item.domain === entry.domain).map(item => item.scope);
    assert.deepEqual(new Set(entry.scopes), new Set(permissions), `${entry.domain}: 安装器与工具权限不一致`);
    assert.ok(registry.list().some((definition) => definition.domain === entry.domain), `${entry.domain}: 注册表中不存在该域`);
  }

  const headings = [...text.matchAll(/^### (\S+) — /gm)].map((match) => match[1]).sort();
  const domains = HOMEOPS_SKILL_MODULES.map((entry) => entry.domain).sort();
  const capabilityDomains = [...new Set(registry.list().map((definition) => definition.domain))].sort();
  assert.deepEqual(headings, domains, 'SKILL.md 模块小节必须与目录一致');
  assert.deepEqual(domains, capabilityDomains, '能力注册表与 skill 模块必须同一套域');
});

test('SKILL.md 只指向运行时发现，不内联 verb 清单', async () => {
  const text = await readSkill();
  assert.match(text, /^---\n/);
  assert.match(text, new RegExp(`name: ${HOMEOPS_SKILL_NAME}\n`));
  assert.match(text, /description: \S.{15,}/);

  assert.ok(text.includes('homeops capabilities --json'), '缺少全量发现入口');
  assert.ok(text.includes('homeops capabilities --domain netdash'), '缺少按模块发现入口');
  assert.ok(text.includes('homeops describe netdash dashboard'), '缺少单能力 describe 入口');

  // 一旦重新长出静态 verb 清单，就会随注册表演进而漂移。
  assert.ok(!/^##\s+verbs\b/im.test(text), '不应再内联 ## Verbs 清单');
});

test('SKILL.md 里的示例调用都必须命中注册表', async () => {
  const registry = getCapabilityRegistry();
  const pattern = /\bhomeops ([A-Za-z][A-Za-z0-9]*) ([a-z][A-Za-z0-9_]*)\b/g;
  const reserved = new Set(['capabilities', 'describe', 'health']);
  const text = await readSkill();
  for (const match of text.matchAll(pattern)) {
    const [, domain, verb] = match;
    if (reserved.has(domain)) continue;
    assert.ok(registry.get(domain, verb), `示例 ${domain} ${verb} 在注册表中不存在（能力改名后请同步 skill）`);
  }
});
