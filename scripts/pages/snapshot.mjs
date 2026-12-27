// Only run in a fresh, isolated directory. No .env, existing database or live HTTP fallback.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NextRequest } from 'next/server.js';

// Load the TypeScript modules after changing cwd so their path constants use the sandbox.
const load = createRequire(import.meta.url);
const root = process.cwd();
process.chdir(process.argv[2]);
const dir = resolve('.data/demo');
if (process.env.DATABASE_URL !== 'file:' + join(dir, 'demo.db')) throw Error('Unexpected demo path');
// Refuse any existing data directory, including symlinks. tsx may already have created a cache in TMPDIR.
mkdirSync('.data');
mkdirSync(dir);
global.fetch = async () => {
  throw Error('Network disabled during static export');
};
const db = new DatabaseSync(join(dir, 'demo.db'));
const migrations = join(root, 'prisma/sqlite/migrations');
for (const path of readdirSync(migrations).sort()) {
  if (/^\d/.test(path)) db.exec(readFileSync(join(migrations, path, 'migration.sql'), 'utf8'));
}
db.close();
load('../../src/scripts/demo-seed.ts');
const routes = [
  'home/navigation',
  'home/layout',
  'settings',
  'ai-config',
  'ai-usage',
  'ai-usage/analysis',
  'v1/admin/features',
  'v1/admin/ai-usage/keys',
  'v1/admin/security/tokens',
  'v1/admin/backups',
  'v1/admin/backups/targets',
  'v1/admin/backups/retention',
  'v1/admin/home/services',
  'v1/admin/home/groups',
  'netdash?mesh=1',
  ...[
    'trends?hours=25',
    'route-trace?dashboard=proxy',
    'route-trace?devices=1',
    'device-limits',
    'gateway',
    'gateway?view=tailscale',
    'firewall',
    'dns/adguard?view=settings',
    'dns/adguard?view=querylog',
    'dns/chinadns',
    'clash',
    'clash/rules',
    'speedtest',
    'infra/hosts',
    'infra/servers',
    'infra/drive',
    'infra/docker',
    'device-owners',
  ].map((path) => 'netdash/' + path),
];
async function generate() {
  const api = {
    '/api/home/widgets': {
      success: true,
      data: {
        widgets: await load('../../src/app/server/home-widgets.server.ts').getHomeWidgets(),
        updatedAt: Date.now(),
      },
    },
  };
  for (const path of routes) {
    const route = load('../../src/app/api/' + path.split('?')[0] + '/route.ts');
    const url = new URL('/api/' + path, process.env.BETTER_AUTH_URL);
    const response = await route.GET(new NextRequest(url, { headers: { host: url.host } }));
    const payload = await response.json();
    if (!response.ok) throw Error('Failed to build ' + path + ': ' + JSON.stringify(payload).slice(0, 150));
    if (path === 'netdash/speedtest')
      payload.data.helper = { ...payload.data.helper, available: true, path: 'demo' };
    api[url.pathname + url.search] = payload;
  }
  const home = load('../../src/app/server/home-services.server.ts');
  const services = await home.getHomeServices();
  for (const card of services) card.probePath = '/health';
  api['/api/v1/admin/home/services'].data.cards = services;
  const { getAiUsageConfigForDisplay } = load('../../src/app/server/ai-usage-config.server.ts');
  const config = await getAiUsageConfigForDisplay();
  api['/api/v1/admin/ai-usage/settings'] = { data: { config: { ...config, apiKey: '' } } };

  const { demoUbus } = load('../../src/app/server/demo-appliances.server.ts');
  const trace = await demoUbus({
    object: 'homeops.trace',
    method: 'inspect',
    args: { domain: 'media.example.org' },
  });
  const { demoContainer } = load('../../src/app/server/demo-infra.server.ts');
  const containers = {};
  for (const host of api['/api/netdash/infra/docker'].data.hosts) {
    for (const item of host.containers) {
      const { detail, logs } = await demoContainer(host.hostId, item.id);
      containers[host.hostId + '/' + item.id] = { detail, logs };
    }
  }
  const result = JSON.stringify({
    api,
    trace,
    containers,
    generatedAt: Date.now(),
    services,
    groups: await home.getHomeServiceGroups(),
    builtInIds: services.filter((item) => home.isBuiltInHomeService(item.id)).map((item) => item.id),
    widgets: home.HOME_WIDGET_OPTIONS,
    widgetOptions: home.getHomeServiceWidgetOptions(),
  });
  for (const value of [process.cwd(), root, process.env.CONFIG_ENCRYPTION_KEY, process.env.BETTER_AUTH_SECRET]) {
    if (result.includes(value)) throw Error('Unexpected environment data in demo');
  }
  writeFileSync('data.json', result);
}
generate()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
