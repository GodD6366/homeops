import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, relative, resolve } from 'node:path';

import { build, transform } from 'esbuild';
import tailwind from '@tailwindcss/postcss';

import manifest from '@/app/manifest';
import { NETDASH_MODULES, NETWORK_TOOLS } from '@/app/netdash/v2/modules';
import { describeCapability, getCapabilityRegistry } from '@/app/server/capabilities';
import { MCP_PROTOCOL_VERSION } from '@/app/server/capabilities/mcp.server';
import { FEATURE_DEFINITIONS } from '@/app/server/features/manifest';
import { visitorPlan } from '@/app/server/smart-home/floorplan-share';
import { createDemoData } from '@/scripts/demo-data';
import { pagesSnapshot } from '@/scripts/pages-snapshot';

import type { Metafile } from 'esbuild';

const out = 'dist/pages';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

function writeHashed(base: string, content: string | Buffer): string {
  const hash = createHash('sha256').update(content).digest('hex').slice(0, 16);
  const dot = base.lastIndexOf('.');
  const name = base.slice(0, dot) + '-' + hash + base.slice(dot);
  writeFileSync(resolve(out, name), content);
  return name;
}

function packHistory(
  history: Record<string, Array<{ time: number; value: number }>>,
): Record<string, [number, number, number[]] | number[]> {
  const packed: Record<string, [number, number, number[]] | number[]> = {};
  for (const [id, rows] of Object.entries(history)) {
    if (rows.length >= 2) {
      const step = rows[1].time - rows[0].time;
      let uniform = step > 0;
      for (let i = 2; i < rows.length && uniform; i++) {
        if (rows[i].time - rows[i - 1].time !== step) uniform = false;
      }
      if (uniform) {
        packed[id] = [rows[0].time, step, rows.map((row) => row.value)];
        continue;
      }
    }
    const flat: number[] = [];
    for (const row of rows) flat.push(row.time, row.value);
    packed[id] = flat;
  }
  return packed;
}

const staticFiles: string[] = [];
copyFileSync('public/icon.svg', out + '/icon.svg');
copyFileSync('public/apple-touch-icon.png', out + '/apple-touch-icon.png');
staticFiles.push('icon.svg', 'apple-touch-icon.png');
const app = manifest();
for (const { src } of app.icons ?? []) {
  copyFileSync('public' + src, out + src);
  staticFiles.push(src.replace(/^\//, ''));
}
writeFileSync(
  out + '/manifest.webmanifest',
  JSON.stringify({
    ...app,
    name: 'HomeOps · 虚构数据演示',
    start_url: './',
    scope: './',
    icons: app.icons?.map((icon) => ({ ...icon, src: '.' + icon.src })),
  }),
);
staticFiles.push('manifest.webmanifest');
copyFileSync('LICENSE', out + '/LICENSE');
staticFiles.push('LICENSE');
const notices = ['three', 'react', 'react-dom', 'lucide-react', 'axios', 'tailwindcss'].map(
  (name) => name + '\n' + readFileSync('node_modules/' + name + '/LICENSE', 'utf8'),
);
writeFileSync(
  out + '/LICENSE.txt',
  [readFileSync('public/netdash-v2/LICENSE.txt', 'utf8'), ...notices].join('\n\n'),
);
staticFiles.push('LICENSE.txt');
writeFileSync(out + '/.nojekyll', '');
staticFiles.push('.nojekyll');

const fixture = createDemoData(Date.UTC(2026, 0, 1));
// 仅导出公开的参数结构和说明。禁止执行 handler、查询实例或复制插件配置。
const capabilities = getCapabilityRegistry()
  .list()
  .filter(({ feature }) => !feature || FEATURE_DEFINITIONS[feature].kind === 'core')
  .map(describeCapability);
const snapshot = pagesSnapshot() as {
  api: Record<string, unknown>;
  trace: unknown;
  containers: Record<string, unknown>;
  generatedAt: number;
  services: unknown[];
  groups: unknown[];
  builtInIds: string[];
  widgets: unknown[];
  widgetOptions: unknown[];
};

const apiByShard: Record<string, Record<string, unknown>> = {
  core: {},
  home: {},
  admin: {},
  ai: {},
  infra: {},
  'netdash-main': {},
  'netdash-tools': {},
};

function classifyApiShard(key: string): keyof typeof apiByShard {
  const path = key.split('?')[0];
  if (path === '/api/home/navigation') return 'core';
  if (path.startsWith('/api/home/') || path.startsWith('/api/v1/admin/home/')) return 'home';
  if (path.startsWith('/api/netdash/infra/')) return 'infra';
  if (
    path.startsWith('/api/netdash/route-trace') ||
    path.startsWith('/api/netdash/dns/') ||
    path.startsWith('/api/netdash/clash')
  ) {
    return 'netdash-tools';
  }
  if (path.startsWith('/api/netdash')) return 'netdash-main';
  if (path.startsWith('/api/ai-usage') || path.startsWith('/api/v1/admin/ai-usage/')) return 'ai';
  if (
    path.startsWith('/api/settings') ||
    path.startsWith('/api/ai-config') ||
    path.startsWith('/api/v1/admin/features') ||
    path.startsWith('/api/v1/admin/security/tokens') ||
    path.startsWith('/api/v1/admin/backups')
  ) {
    return 'admin';
  }
  throw new Error('未分配演示数据分片的 API 路径: ' + key);
}

for (const [key, value] of Object.entries(snapshot.api)) {
  const bucket = classifyApiShard(key);
  apiByShard[bucket][key] = value;
}

const { history: houseHistory, ...smartSnapshotBase } = fixture.house.snapshot;
const shardPayloads: Record<string, unknown> = {
  core: {
    generatedAt: snapshot.generatedAt,
    routerUpdatedAt: fixture.router.updatedAt,
    protocol: MCP_PROTOCOL_VERSION,
    capabilitiesCount: capabilities.length,
    api: apiByShard.core,
  },
  smart: {
    snapshot: smartSnapshotBase,
    historyPacked: packHistory(houseHistory),
  },
  floorplan: {
    plan: fixture.house.plan,
    bindings: fixture.house.bindings,
    floorplan: fixture.floorplan,
    mesh: fixture.mesh,
    visitor: visitorPlan(fixture.house.plan),
  },
  home: {
    services: snapshot.services,
    groups: snapshot.groups,
    builtInIds: snapshot.builtInIds,
    widgets: snapshot.widgets,
    widgetOptions: snapshot.widgetOptions,
    api: apiByShard.home,
  },
  admin: {
    api: apiByShard.admin,
  },
  docs: {
    capabilities,
  },
  ai: {
    api: apiByShard.ai,
  },
  infra: {
    containers: snapshot.containers,
    api: apiByShard.infra,
  },
  'netdash-main': {
    api: apiByShard['netdash-main'],
  },
  'netdash-tools': {
    trace: snapshot.trace,
    api: apiByShard['netdash-tools'],
  },
};

const shardFiles: Record<string, string> = {};
for (const [name, payload] of Object.entries(shardPayloads)) {
  shardFiles[name] = writeHashed(`data-${name}.js`, 'export default ' + JSON.stringify(payload) + ';\n');
}

// 仅修改发布副本。上游嵌入页使用宿主的绝对路由，Pages 用片段路由保留项目子目录。
let dashboardHtml = readFileSync('public/netdash-v2/index.html', 'utf8');
const bridge = readFileSync('scripts/pages/bridge.js', 'utf8');
const replacements = [
  ["connect-src 'self'", "connect-src 'none'"],
  ['window.parent.location', 'window.parent.demoLocation'],
  ['window.parent.history', 'window.parent.demoHistory'],
  ['location.replace("/admin/netdash/v2")', 'location.replace("./")'],
  ['<script type="module">', '<script>' + bridge + '</script><script type="module">'],
];
for (const [from, to] of replacements) {
  if (!dashboardHtml.includes(from)) throw new Error('请检查 NetDash 静态适配项 ' + from);
  dashboardHtml = dashboardHtml.replaceAll(from, () => to);
}
const dashboardFile = writeHashed('dashboard.html', dashboardHtml);

const ROUTE_ENTRY_MAP: Record<string, string> = {
  smart: 'scripts/pages/routes/smart.jsx',
  scene: 'scripts/pages/routes/floorplan.jsx',
  visit: 'scripts/pages/routes/shared-floorplan.jsx',
  dashboard: 'scripts/pages/routes/dashboard.jsx',
  home: 'scripts/pages/routes/home.jsx',
  layout: 'scripts/pages/routes/servers.jsx',
  system: 'scripts/pages/routes/settings.jsx',
  features: 'scripts/pages/routes/features.jsx',
  backups: 'scripts/pages/routes/backups.jsx',
  tokens: 'scripts/pages/routes/tokens.jsx',
  operations: 'scripts/pages/routes/operations.jsx',
  agent: 'scripts/pages/routes/agent.jsx',
  usage: 'scripts/pages/routes/ai-usage.jsx',
  'usage-settings': 'scripts/pages/routes/ai-usage-settings.jsx',
  docs: 'scripts/pages/routes/docs.jsx',
};

function collectReachable(metafile: Metafile, startOutput: string, includeDynamic = false) {
  const js = new Set<string>();
  const css = new Set<string>();
  const visited = new Set<string>();
  const queue = [startOutput];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const info = metafile.outputs[current];
    if (!info) continue;
    if (current.endsWith('.js')) js.add(current);
    if (info.cssBundle) css.add(info.cssBundle);
    for (const imp of info.imports) {
      if (imp.external) continue;
      const follow = imp.kind === 'import-statement' || (includeDynamic && imp.kind === 'dynamic-import');
      if (follow && metafile.outputs[imp.path]) {
        queue.push(imp.path);
      }
    }
  }
  return { js, css };
}

function toPublicHref(outputPath: string): string {
  return './' + relative(out, outputPath).replaceAll('\\', '/');
}

// 静态版打包与应用一致的页面组件和 Tailwind 样式，替换 Next.js 路由及服务端入口。
async function buildConsole() {
  const requireFromProject = createRequire(resolve('package.json'));
  const postcss = requireFromProject(
    requireFromProject.resolve('postcss', {
      paths: [requireFromProject.resolve('@tailwindcss/postcss')],
    }),
  );
  const from = resolve('src/app/globals.css');
  const rawGlobals = await postcss([tailwind()]).process(readFileSync(from, 'utf8'), { from });
  const minifiedGlobals = await transform(rawGlobals.css, { loader: 'css', minify: true });
  const globalsFile = writeHashed('globals.css', minifiedGlobals.code);

  const entryPoints: Record<string, string> = {
    console: 'scripts/pages/console.jsx',
    ...Object.fromEntries(
      Object.entries(ROUTE_ENTRY_MAP).map(([routeId, path]) => ['r-' + routeId, path]),
    ),
  };

  const { metafile } = await build({
    entryPoints,
    outdir: out,
    splitting: true,
    bundle: true,
    metafile: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    entryNames: '[name]-[hash]',
    chunkNames: 'c-[name]-[hash]',
    assetNames: 'a-[name]-[hash]',
    alias: {
      '@/app/admin/smart-home/floorplan/save-placements': resolve('scripts/pages/placements.js'),
      'next/navigation': resolve('scripts/pages/shell.jsx'),
      'next/link': resolve('scripts/pages/link.jsx'),
      'next/image': resolve('scripts/pages/image.jsx'),
      'next/dynamic': resolve('scripts/pages/dynamic.jsx'),
    },
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'pages-routing',
        setup(builder) {
          builder.onResolve({ filter: /^\.\/data-core\.js$/ }, () => ({
            path: './' + shardFiles.core,
            external: true,
          }));
          builder.onLoad(
            { filter: /(?:dashboard|infrastructure|trace|floorplan\/(?:view|share-button)|network-tools)\.tsx$/ },
            ({ path }) => ({
              loader: 'tsx',
              contents: readFileSync(path, 'utf8')
                .replace(/"\/netdash-v2\/index\.html\?v=\d+"/, JSON.stringify('./' + dashboardFile))
                .replaceAll('new URL(window.location.href)', 'new URL(window.demoLocation.href)')
                .replaceAll('window.location.search', 'window.demoLocation.search')
                .replaceAll('window.history.replaceState', 'window.demoHistory.replaceState')
                .replace(
                  "new URL('/share/floorplan#' + link.token, window.location.origin)",
                  "new URL('./?visit#' + link.token, window.location.href)",
                )
                .replace(
                  '免登录 · 全部图层只读，含施工照片、布线、设备名称和网络接入信息',
                  '本浏览器只读预览 · 保持演示页开启',
                ),
            }),
          );
        },
      },
    ],
  });

  const serverInput = Object.keys(metafile.inputs).find(
    (path) =>
      path.startsWith('src/app/server/') || path.startsWith('src/generated/') || path.endsWith('.server.ts'),
  );
  if (serverInput) throw new Error('浏览器包引入了服务端代码 ' + serverInput);

  const outputs = metafile.outputs;
  const consoleEntryPath = Object.keys(outputs).find(
    (file) => file.endsWith('.js') && outputs[file].entryPoint === 'scripts/pages/console.jsx',
  );
  if (!consoleEntryPath) throw new Error('缺少 console 入口输出');
  const consoleCssPath = outputs[consoleEntryPath].cssBundle;
  if (!consoleCssPath) throw new Error('缺少 console 样式输出');

  const coreGraph = collectReachable(metafile, consoleEntryPath);
  const coreJsPreloads = [
    ...Array.from(coreGraph.js)
      .filter((file) => file !== consoleEntryPath)
      .map(toPublicHref),
    './' + shardFiles.core,
  ];
  const coreCssSet = new Set(Array.from(coreGraph.css).map(toPublicHref));

  const routeManifest: Record<string, { entry: string; js: string[]; css: string[] }> = {};
  for (const [routeId, entryPoint] of Object.entries(ROUTE_ENTRY_MAP)) {
    const chunkPath = Object.keys(outputs).find(
      (file) => file.endsWith('.js') && outputs[file].entryPoint === entryPoint,
    );
    if (!chunkPath) throw new Error('缺少路由分包输出: ' + routeId + ' (' + entryPoint + ')');
    // Preload dynamic 3D stage chunk immediately on floorplan/visitor routes to avoid waterfall.
    const includeDynamic = routeId === 'scene' || routeId === 'visit';
    const graph = collectReachable(metafile, chunkPath, includeDynamic);
    const js = Array.from(graph.js)
      .filter((file) => !coreGraph.js.has(file))
      .map(toPublicHref);
    const css = Array.from(graph.css)
      .map(toPublicHref)
      .filter((href) => !coreCssSet.has(href));
    routeManifest[routeId] = { entry: toPublicHref(chunkPath), js, css };
  }

  const shardHrefs = Object.fromEntries(
    Object.entries(shardFiles).map(([name, file]) => [name, './' + file]),
  );
  const netdashKeys = new Set([
    'overview',
    ...Object.keys(NETDASH_MODULES),
    ...Object.keys(NETWORK_TOOLS),
  ]);
  const preloadSource = `
const MANIFEST = ${JSON.stringify({ shards: shardHrefs, routes: routeManifest })};
const NETDASH_KEYS = new Set(${JSON.stringify(Array.from(netdashKeys))});
window.__PAGES_MANIFEST__ = MANIFEST;
(function preloadInitialRoute() {
  const isVisitor = location.search === '?visit';
  let routeId = 'smart';
  let dataKeys = ['smart'];
  if (isVisitor) {
    routeId = 'visit';
    dataKeys = ['floorplan'];
  } else {
    const raw = (location.hash.slice(2) || 'smart').split('?');
    const name = raw[0] || 'smart';
    const query = raw[1] || '';
    if (name === 'smart') { routeId = 'smart'; dataKeys = ['smart']; }
    else if (name === 'scene' || name === 'share') { routeId = 'scene'; dataKeys = ['floorplan', 'smart']; }
    else if (name === 'home') { routeId = 'home'; dataKeys = ['home']; }
    else if (name === 'layout') { routeId = 'layout'; dataKeys = ['home']; }
    else if (name === 'system' || name === 'ai') { routeId = 'system'; dataKeys = ['admin', 'home']; }
    else if (name === 'features') { routeId = 'features'; dataKeys = ['admin']; }
    else if (name === 'backups') { routeId = 'backups'; dataKeys = ['admin']; }
    else if (name === 'tokens') { routeId = 'tokens'; dataKeys = ['admin']; }
    else if (name === 'operations') { routeId = 'operations'; dataKeys = []; }
    else if (name === 'agent') { routeId = 'agent'; dataKeys = ['admin']; }
    else if (name === 'docs') { routeId = 'docs'; dataKeys = ['docs']; }
    else if (name === 'usage') {
      routeId = new URLSearchParams(query).get('view') === 'settings' ? 'usage-settings' : 'usage';
      dataKeys = ['ai'];
    } else if (NETDASH_KEYS.has(name)) {
      routeId = 'dashboard';
      if (name === 'servers' || name === 'docker' || name === 'drive') dataKeys = ['infra'];
      else if (['proxy', 'clash', 'adguard', 'chinadns', 'devices', 'trace'].includes(name)) dataKeys = ['netdash-tools', 'netdash-main'];
      else dataKeys = ['netdash-main'];
    } else {
      routeId = 'home';
      dataKeys = ['home'];
    }
  }
  const route = MANIFEST.routes[routeId];
  if (!route) return;
  const head = document.head;
  for (const href of route.css) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.dataset.routeCss = href;
    link.addEventListener('load', () => { link.dataset.loaded = '1'; }, { once: true });
    link.addEventListener('error', () => { link.dataset.loaded = '1'; }, { once: true });
    head.appendChild(link);
  }
  const moduleHrefs = [...route.js, ...dataKeys.map((k) => MANIFEST.shards[k]).filter(Boolean)];
  for (const href of moduleHrefs) {
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = href;
    head.appendChild(link);
  }
})();
`;
  const minifiedPreload = await transform(preloadSource, { loader: 'js', minify: true, target: 'es2022' });
  const preloadFile = writeHashed('preload.js', minifiedPreload.code);

  const consoleFile = basename(consoleEntryPath);
  const consoleCssFile = basename(consoleCssPath);
  const preloadTags = coreJsPreloads
    .map((href) => `    <link rel="modulepreload" href="${href}" />`)
    .join('\n');

  let index = readFileSync('scripts/pages/index.html', 'utf8');
  const htmlReplacements: Array<[string, string]> = [
    ['./globals.css', './' + globalsFile],
    ['./console.css', './' + consoleCssFile],
    ['./preload.js', './' + preloadFile],
    ['./console.js', './' + consoleFile],
    ['    <!-- PRELOADS -->', preloadTags],
  ];
  for (const [fromStr, toStr] of htmlReplacements) {
    if (!index.includes(fromStr)) throw new Error('缺少 Pages 入口占位符 ' + fromStr);
    index = index.replaceAll(fromStr, toStr);
  }
  writeFileSync(resolve(out, 'index.html'), index);

  const builtFiles = [
    ...staticFiles,
    ...Object.values(shardFiles),
    dashboardFile,
    globalsFile,
    preloadFile,
    ...Object.keys(outputs).map((file) => relative(out, file)),
    'index.html',
  ];
  const buildVersion = createHash('sha256')
    .update(builtFiles.slice().sort().join('\n'))
    .digest('hex')
    .slice(0, 12);
  const swSource = readFileSync('scripts/pages/sw.js', 'utf8').replaceAll('__BUILD_VERSION__', buildVersion);
  const minifiedSw = await transform(swSource, { loader: 'js', minify: true, target: 'es2022' });
  writeFileSync(resolve(out, 'sw.js'), minifiedSw.code);

  const expected = new Set([...builtFiles, 'sw.js']);
  const entries = readdirSync(out, { withFileTypes: true });
  if (entries.length !== expected.size || entries.some((entry) => !entry.isFile() || !expected.has(entry.name))) {
    const actualNames = entries.map((e) => e.name).sort();
    const expectedNames = Array.from(expected).sort();
    throw new Error(
      '发布目录与静态资源清单不一致\nactual: ' +
        actualNames.join(', ') +
        '\nexpected: ' +
        expectedNames.join(', '),
    );
  }
}

void buildConsole().catch((error) => {
  console.error('构建 Pages 演示失败', error);
  process.exitCode = 1;
});
