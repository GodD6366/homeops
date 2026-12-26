import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_HOME_SERVICES,
  DEFAULT_HOME_SERVICE_GROUPS,
  mergeUnseenBuiltInWidgets,
  normalizeHomeServiceCards,
  normalizeHomeServiceGroups,
  prepareHomeServiceCreate,
} from '@/app/server/home-services.server';

function normalizeOne(
  card: Record<string, unknown>,
  groups?: Parameters<typeof normalizeHomeServiceCards>[1],
  options?: Parameters<typeof normalizeHomeServiceCards>[2],
) {
  const [normalized] = normalizeHomeServiceCards({ cards: [card] }, groups, options);
  return normalized;
}

const CUSTOM_GROUPS = [
  { id: 'a', label: '分组 A', short: 'A' },
  { id: 'b', label: '分组 B', short: '' },
];

test('内置卡片显式清空 host / deploy / probePath 后不会被默认值回填', () => {
  const card = normalizeOne({
    id: 'sub2api',
    name: 'Sub2API',
    href: 'http://10.23.42.18:8888',
    group: 'public',
    accent: 'green',
    host: '',
    deploy: '',
    probePath: '',
  });

  assert.equal(card.host, '');
  assert.equal(card.deploy, '');
  assert.equal(card.probePath, '');
});

test('清空后的配置再次保存（读回归一化结果）仍保持为空', () => {
  const saved = normalizeOne({
    id: 'sub2api',
    name: 'Sub2API',
    href: 'http://10.23.42.18:8888',
    group: 'public',
    accent: 'green',
    host: '',
    deploy: '',
    probePath: '',
  });
  const reloaded = normalizeOne({ ...saved });

  assert.equal(reloaded.host, '');
  assert.equal(reloaded.deploy, '');
  assert.equal(reloaded.probePath, '');
});

test('缺失的主机和部署字段保持为空，仅补通用探活路径', () => {
  const card = normalizeOne({
    id: 'sub2api',
    name: 'Sub2API',
    href: 'http://10.23.42.18:8888',
    group: 'public',
    accent: 'green',
  });

  assert.equal(card.host, '');
  assert.equal(card.deploy, '');
  assert.equal(card.probePath, '/health');
});

test('主机名首尾与中间多余空白会被合并成一个空格', () => {
  const card = normalizeOne({
    id: 'custom-host',
    name: '自定义',
    href: 'http://10.23.42.9:8080',
    group: 'intranet',
    accent: 'cyan',
    host: '  软路由   10.23.42.4  ',
  });

  assert.equal(card.host, '软路由 10.23.42.4');
});

test('非内置卡片允许主机为空，不会套用任何默认值', () => {
  const card = normalizeOne({
    id: 'custom-empty-host',
    name: '自定义',
    href: 'http://10.23.42.9:8080',
    group: 'intranet',
    accent: 'cyan',
    host: '',
  });

  assert.equal(card.host, '');
  assert.equal(card.deploy, '');
  assert.equal(card.probePath, '');
});


test('分组清单支持自定义 id、英文副标题与顺序', () => {
  const groups = normalizeHomeServiceGroups([
    { id: 'core', label: '核心服务', short: 'CORE' },
    { id: 'my-group', label: '我的服务', short: 'MINE' },
  ]);

  assert.deepEqual(groups.map((group) => group.id), ['core', 'my-group']);
  assert.equal(groups[1].label, '我的服务');
  assert.equal(groups[1].short, 'MINE');
});

test('分组清单为空或缺少名称时拒绝保存', () => {
  assert.throws(() => normalizeHomeServiceGroups([]), /至少需要保留一个分组/);
  assert.throws(() => normalizeHomeServiceGroups([{ id: 'x' }]), /分组名称不能为空/);
});

test('卡片可以归入自定义分组', () => {
  const card = normalizeOne({
    id: 'custom-group-card',
    name: '自定义',
    href: 'http://10.23.42.9:8080',
    group: 'b',
    accent: 'cyan',
  }, CUSTOM_GROUPS);

  assert.equal(card.group, 'b');
});

test('已保存的 MySpeed 卡片在 Widget 为空时接上测速数据', () => {
  const card = normalizeOne({
    id: 'myspeed',
    name: 'MySpeed',
    href: 'http://10.23.42.12:5216',
    group: 'intranet',
    accent: 'amber',
    widgetId: null,
  });

  assert.equal(card.widgetId, 'myspeed');
  assert.equal(card.href, 'http://10.23.42.12:5216/');
  assert.equal(normalizeOne({ ...card, name: '家庭测速' }).href, card.href);
  for (const href of ['//external.invalid', '/\\external.invalid', 'javascript:void(0)']) {
    assert.throws(() => normalizeOne({ ...card, href }), /服务地址/);
  }
  assert.equal(card.group, 'core');
  assert.equal(card.tier, 'primary');
});

test('MySpeed 已经改到其他分组时保持不动', () => {
  const card = normalizeOne({
    id: 'myspeed',
    name: 'MySpeed',
    href: 'http://10.23.42.12:5216',
    group: 'public',
    accent: 'amber',
    widgetId: 'myspeed',
  });

  assert.equal(card.group, 'public');
});

test('已保存的 NewAPI、Dokploy 和 AI Dashboard 在 Widget 为空时接上对应数据', () => {
  const newapi = normalizeOne({
    id: 'newapi',
    name: 'NewAPI',
    href: 'https://ai-api.example.com',
    group: 'public',
    accent: 'pink',
    widgetId: null,
  });
  const dokploy = normalizeOne({
    id: 'dokploy',
    name: 'Dokploy',
    href: 'http://10.23.42.18:3000',
    group: 'intranet',
    accent: 'violet',
    widgetId: null,
  });
  const dashboard = normalizeOne({
    id: 'ai-dashboard',
    name: 'AI Dashboard',
    href: 'https://ai-dashboard.example.org',
    group: 'public',
    accent: 'cyan',
    widgetId: null,
  });

  assert.equal(newapi.widgetId, 'newapi');
  assert.equal(dokploy.widgetId, 'probe');
  assert.equal(dokploy.probePath, '/api/health');
  assert.equal(dashboard.widgetId, 'probe');
  assert.equal(dashboard.probePath, '/api/health');
  assert.equal(dashboard.href, 'https://ai-dashboard.example.org/');
});

test('显式选择无 Widget 后保存不再补回', () => {
  const card = normalizeOne({
    id: 'newapi',
    name: 'NewAPI',
    href: 'https://ai-api.example.com',
    group: 'public',
    accent: 'pink',
    widgetId: null,
  }, undefined, { fillClearedWidget: false });

  assert.equal(card.widgetId, null);
});

test('卡片已经选了其他 Widget 或清空探活路径时保持原样', () => {
  const card = normalizeOne({
    id: 'dokploy',
    name: 'Dokploy',
    href: 'http://10.23.42.18:3000',
    group: 'intranet',
    accent: 'violet',
    widgetId: 'uptime',
    probePath: '',
  });

  assert.equal(card.widgetId, 'uptime');
  assert.equal(card.probePath, '');
});

test('旧清单会补上当时还没有的内置卡片，当前版本不再补回', () => {
  const existing = normalizeOne({
    id: 'newapi',
    name: 'NewAPI',
    href: 'https://ai-api.example.com',
    group: 'public',
    accent: 'pink',
    widgetId: null,
  });
  const merged = mergeUnseenBuiltInWidgets([existing], 1);
  const ids = merged.map((card) => card.id);

  assert.deepEqual(ids, ['newapi', 'myspeed']);
  assert.deepEqual(DEFAULT_HOME_SERVICES.map(card => card.href), ['/admin/netdash/v2/speed']);
  assert.equal(mergeUnseenBuiltInWidgets(merged, 1).length, merged.length);
  assert.deepEqual(mergeUnseenBuiltInWidgets([existing], 4), [existing]);
  assert.equal(mergeUnseenBuiltInWidgets(merged, 4).length, merged.length);
});

test('只给名称和公网地址时能补出可保存的卡片', () => {
  const draft = prepareHomeServiceCreate({
    name: 'Multica',
    href: 'https://multica.example.com',
  }, [], DEFAULT_HOME_SERVICE_GROUPS);
  const [card] = normalizeHomeServiceCards({ cards: [draft] });

  assert.equal(card.id, 'multica');
  assert.equal(card.group, 'public');
  assert.equal(card.accent, 'cyan');
  assert.equal(card.widgetId, null);
  assert.equal(card.enabled, true);
  assert.equal(card.tier, 'secondary');
  assert.equal(card.host, 'multica.example.com');
  assert.equal(card.href, 'https://multica.example.com/');
});

test('局域网地址默认归到 intranet，探活路径会补上前导斜杠', () => {
  const draft = prepareHomeServiceCreate({
    name: 'Camera',
    href: 'http://10.23.42.18:1984',
    widgetId: 'probe',
    probePath: 'api',
  }, [], DEFAULT_HOME_SERVICE_GROUPS);
  const [card] = normalizeHomeServiceCards({ cards: [draft] }, undefined, { fillClearedWidget: false });

  assert.equal(card.group, 'intranet');
  assert.equal(card.widgetId, 'probe');
  assert.equal(card.probePath, '/api');
});

test('相同 id 或相同地址不能再新增', () => {
  const existing = normalizeHomeServiceCards({
    cards: [{
      id: 'multica',
      name: 'Multica',
      href: 'https://multica.example.com/',
      group: 'public',
      accent: 'cyan',
      widgetId: null,
    }],
  }, undefined, { fillClearedWidget: false });

  assert.throws(
    () => prepareHomeServiceCreate({ name: '另一个', href: 'http://10.23.42.9:1', id: 'multica' }, existing, DEFAULT_HOME_SERVICE_GROUPS),
    /已存在/,
  );
  assert.throws(
    () => prepareHomeServiceCreate({ name: '别的入口', href: 'https://multica.example.com' }, existing, DEFAULT_HOME_SERVICE_GROUPS),
    /已有卡片/,
  );
});

test('已停用的 Homepage 旧导航和 go2rtc 保存时会被去掉', () => {
  const cards = normalizeHomeServiceCards({
    cards: [
      {
        id: 'go2rtc',
        name: 'go2rtc',
        href: 'http://10.23.42.18:1984',
        group: 'intranet',
        accent: 'green',
      },
      {
        id: 'homepage-legacy',
        name: 'Homepage 旧导航',
        href: 'https://tab.example.com',
        group: 'intranet',
        accent: 'violet',
      },
      {
        id: 'newapi',
        name: 'NewAPI',
        href: 'https://ai-api.example.com',
        group: 'public',
        accent: 'pink',
        widgetId: 'newapi',
      },
    ],
  });

  assert.deepEqual(cards.map((card) => card.id), ['newapi']);
  assert.equal(DEFAULT_HOME_SERVICES.some((card) => card.id === 'go2rtc' || card.id === 'homepage-legacy'), false);
});

test('服务地址完全由已存配置决定', () => {
  const miloco = normalizeOne({
    id: 'miloco',
    name: 'Miloco',
    href: 'http://10.23.42.13:1810',
    group: 'intranetWidget',
    accent: 'cyan',
  });
  const customMiloco = normalizeOne({
    id: 'miloco',
    name: 'Miloco',
    href: 'http://10.23.42.50:1810',
    group: 'intranetWidget',
    accent: 'cyan',
    host: 'other',
  });
  const dashboard = normalizeOne({
    id: 'ai-dashboard',
    name: 'AI 大盘',
    href: 'https://ai-dashboard.example.org/other',
    group: 'public',
    accent: 'cyan',
  });
  const neko = normalizeOne({
    id: 'neko-master',
    name: 'Neko',
    href: 'http://10.23.42.12:3000/',
    group: 'intranet',
    accent: 'green',
  });
  const customNeko = normalizeOne({
    id: 'neko-master',
    name: 'Neko',
    href: 'http://10.23.42.12:3010',
    group: 'intranet',
    accent: 'green',
  });

  assert.equal(miloco.href, 'http://10.23.42.13:1810/');
  assert.equal(miloco.host, '');
  assert.equal(customMiloco.href, 'http://10.23.42.50:1810/');
  assert.equal(customMiloco.host, 'other');
  assert.equal(dashboard.href, 'https://ai-dashboard.example.org/other');
  assert.equal(neko.href, 'http://10.23.42.12:3000/');
  assert.equal(neko.probePath, '/');
  assert.equal(customNeko.href, 'http://10.23.42.12:3010/');
  const nekoApi = normalizeOne({
    id: 'neko-master',
    name: 'Neko',
    href: 'http://10.23.42.12:3001',
    group: 'intranet',
    accent: 'green',
  });
  assert.equal(nekoApi.href, 'http://10.23.42.12:3001/');

  const notebook = normalizeOne({
    id: 'open-notebook',
    name: 'Open Notebook',
    href: 'http://10.23.42.12:5055',
    group: 'intranet',
    accent: 'cyan',
  });
  const customNotebook = normalizeOne({
    id: 'open-notebook',
    name: 'Open Notebook',
    href: 'http://10.23.42.12:5056',
    group: 'intranet',
    accent: 'cyan',
  });
  assert.equal(notebook.href, 'http://10.23.42.12:5055/');
  assert.equal(customNotebook.href, 'http://10.23.42.12:5056/');
});

test('MySpeed 卡片已选择其他 Widget 时不被测速模块覆盖', () => {
  const card = normalizeOne({
    id: 'myspeed',
    name: 'MySpeed',
    href: 'http://10.23.42.12:5216',
    group: 'intranet',
    accent: 'amber',
    widgetId: 'uptime',
  });

  assert.equal(card.widgetId, 'uptime');
});

test('保存时未知分组报错，读取时回退到第一个分组', () => {
  const raw = {
    id: 'unknown-group-card',
    name: '自定义',
    href: 'http://10.23.42.9:8080',
    group: 'missing',
    accent: 'cyan',
  };

  assert.throws(() => normalizeHomeServiceCards({ cards: [raw] }, CUSTOM_GROUPS), /分组无效/);
  const [fallback] = normalizeHomeServiceCards({ cards: [raw] }, CUSTOM_GROUPS, { fallbackGroup: true });
  assert.equal(fallback.group, 'a');
});
