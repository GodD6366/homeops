import assert from 'node:assert/strict';
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const read = file => readFileSync(file, 'utf8');
const save = (file, text) => writeFileSync(file, text.trim() + '\n');
const json = value => JSON.stringify(value, null, 2);
const unique = values => assert.equal(new Set(values).size, values.length, '扩展注册项冲突');
const check = value => assert.match(value, /^[a-z][a-z0-9-]*$/);

/** 仅安装受信任的源码。路由和服务端文件必须是新增文件，不能覆盖核心。 */
function install(source, target) {
  assert(lstatSync(source).isDirectory(), '需要扩展目录');
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(target, entry.name);
    assert(!entry.name.startsWith('.') && entry.name !== 'node_modules');
    if (entry.isDirectory()) {
      if (existsSync(to)) assert(lstatSync(to).isDirectory());
      install(from, to);
    } else {
      assert(entry.isFile(), '不允许链接或特殊文件');
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to, constants.COPYFILE_EXCL);
    }
  }
}

/** 在新解包的源码树构建静态注册表。开发工作树、运行实例和演示库不能作为目标。 */
export function composeExtensions(root, ids, { avatar } = {}) {
  assert(!['.git', '.data', '.env.local', 'node_modules', '.composed'].some(file => existsSync(file)),
    '仅可在全新解包的构建目录安装');
  if (avatar) {
    const folder = 'src/app/admin/smart-home/floorplan/';
    assert(lstatSync(avatar).isFile());
    copyFileSync(avatar, folder + 'instance-avatar.ts', constants.COPYFILE_EXCL);
    save(folder + 'avatar.ts', [
      "import { createAvatar as custom } from '@/app/admin/smart-home/floorplan/instance-avatar';",
      "import type { createAvatar as standard } from '@/app/admin/smart-home/floorplan/default-avatar';",
      "export const createAvatar: typeof standard = custom;",
    ].join('\n'));
  }
  unique(ids);
  const manifestPath = 'src/app/server/features/manifest.ts';
  const manifest = read(manifestPath);
  const entries = ids.map(id => {
    check(id);
    const dir = resolve(root, id);
    assert(lstatSync(dir).isDirectory());
    const spec = JSON.parse(read(join(dir, 'extension.json')));
    const { feature, scopes = [], skill } = spec;
    assert.match(feature, /^[a-z][A-Za-z0-9]*$/);
    assert(!manifest.includes("'" + feature + "'"), '扩展与核心功能同名');
    for (const item of scopes) {
      assert.match(item.scope, /^[a-zA-Z0-9-]+(:[a-zA-Z0-9-]+)+$/);
      if (item.assistant) assert(!item.write && item.scope.endsWith(':read'));
    }
    if (skill) {
      assert.equal(skill.domain, feature);
      assert.deepEqual([...skill.scopes].sort(), scopes.map(x => x.scope).sort());
      const section = read(join(dir, 'skill.md')).trim();
      assert(section.startsWith('### ' + feature + ' — '));
      spec.section = section;
    }
    install(join(dir, 'plugin'), 'src/plugins/' + id);
    if (existsSync(join(dir, 'files'))) {
      for (const folder of readdirSync(join(dir, 'files'))) {
        assert(['src', 'public', 'openclaw'].includes(folder));
        install(join(dir, 'files', folder), folder);
      }
    }
    return { ...spec, scopes, id };
  });
  const all = entries.flatMap(e => e.scopes);
  const settings = entries.flatMap(e => e.settings ?? []);
  unique(entries.map(e => e.feature));
  unique(all.map(s => s.scope));
  unique(settings.map(s => s.key));
  for (const setting of settings) {
    assert.match(setting.key, /^[A-Z][A-Z0-9_]*$/);
    assert(!read('src/app/server/app-config.server.ts').includes("key: '" + setting.key + "'"));
    if (setting.sensitive || setting.type === 'password') assert.equal(setting.default, undefined);
  }
  const groups = entries.filter(e => e.scopes.length).map(e => ({
    id: e.feature, label: e.label, description: e.description,
    items: e.scopes.map(({ scope, label, write }) => ({ scope, label, write })),
  }));
  const declaration = (key, value) => 'export const ' + key + ' = ' + json(value) + ' as const;';
  const registry = (suffix, file, variable) => [
    ...entries.map(e => "import { " + e.feature + suffix + " } from '@/plugins/" + e.id + file + "';"),
    'export const ' + variable + ' = [' + entries.map(e => e.feature + suffix).join(', ') + '] as const;',
  ].join('\n');
  save('src/plugins/installed.ts', [
    registry('PluginManifest', '/manifest', 'installedManifests'),
    declaration('extensionKeys', entries.map(e => e.feature)),
    declaration('extensionScopes', all.map(s => s.scope)),
    declaration('assistantReadScopes', all.filter(s => s.assistant).map(s => s.scope)),
    declaration('extensionScopeGroups', groups),
    declaration('extensionSkills', entries.flatMap(e => e.skill ? [e.skill] : [])),
  ].join('\n'));
  save('src/plugins/installed.server.ts', registry('Plugin', '', 'installedPlugins'));
  save('src/plugins/settings.server.ts', [
    declaration('extensionSettings', settings.map(s => Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'default')))),
    declaration('extensionFeatures', entries.map(e => ({ key: e.feature, label: e.label, description: e.description, defaultValue: true }))),
    'export const extensionDefaults: Record<string, string | number | boolean> = ' +
      json(Object.fromEntries(settings.filter(s => s.default !== undefined).map(s => [s.key, s.default]))) + ';',
  ].join('\n'));
  function insert(file, anchor, addition) {
    const parts = read(file).split(anchor);
    assert.equal(parts.length, 2, '扩展接入点已变化 ' + file);
    save(file, parts.join(addition + anchor));
  }
  insert(manifestPath, '  smartHome: {', entries.map(e =>
    '  ' + e.feature + ': fromPlugin(' + json(e.feature) + ', ' + json(e.requiredSettings ?? []) + '),\n').join(''));
  insert('skills/homeops/SKILL.md', '## Module reference', entries.filter(e => e.skill).map(e => e.section + '\n\n').join(''));
  save('.composed', json(ids));
}
