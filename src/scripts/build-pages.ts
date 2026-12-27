import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { build } from 'esbuild';
import tailwind from '@tailwindcss/postcss';

import manifest from '@/app/manifest';
import { describeCapability, getCapabilityRegistry } from '@/app/server/capabilities';
import { MCP_PROTOCOL_VERSION } from '@/app/server/capabilities/mcp.server';
import { FEATURE_DEFINITIONS } from '@/app/server/features/manifest';
import { visitorPlan } from '@/app/server/smart-home/floorplan-share';
import { createDemoData } from '@/scripts/demo-data';
import { pagesSnapshot } from '@/scripts/pages-snapshot';

const out = 'dist/pages';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFileSync('scripts/pages/index.html', out + '/index.html');
copyFileSync('public/icon.svg', out + '/icon.svg');
copyFileSync('public/apple-touch-icon.png', out + '/apple-touch-icon.png');
const app = manifest();
for (const { src } of app.icons ?? []) copyFileSync('public' + src, out + src);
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
copyFileSync('LICENSE', out + '/LICENSE');
const notices = ['three', 'react', 'react-dom', 'lucide-react', 'axios', 'tailwindcss'].map(
  (name) => name + '\n' + readFileSync('node_modules/' + name + '/LICENSE', 'utf8'),
);
writeFileSync(
  out + '/LICENSE.txt',
  [readFileSync('public/netdash-v2/LICENSE.txt', 'utf8'), ...notices].join('\n\n'),
);
writeFileSync(out + '/.nojekyll', '');
const fixture = createDemoData(Date.UTC(2026, 0, 1));
// 仅导出公开的参数结构和说明。禁止执行 handler、查询实例或复制插件配置。
const capabilities = getCapabilityRegistry()
  .list()
  .filter(({ feature }) => !feature || FEATURE_DEFINITIONS[feature].kind === 'core')
  .map(describeCapability);
const data = {
  ...fixture,
  ...pagesSnapshot(),
  capabilities,
  protocol: MCP_PROTOCOL_VERSION,
  visitor: visitorPlan(fixture.house.plan),
};
writeFileSync(out + '/fixture.js', 'const fixture = ' + JSON.stringify(data) + ';\nexport default fixture;\n');

// 仅修改发布副本。上游嵌入页使用宿主的绝对路由，Pages 用片段路由保留项目子目录。
let html = readFileSync('public/netdash-v2/index.html', 'utf8');
const bridge = readFileSync('scripts/pages/bridge.js', 'utf8');
const replacements = [
  ["connect-src 'self'", "connect-src 'none'"],
  ['window.parent.location', 'window.parent.demoLocation'],
  ['window.parent.history', 'window.parent.demoHistory'],
  ['location.replace("/admin/netdash/v2")', 'location.replace("./")'],
  ['<script type="module">', '<script>' + bridge + '</script><script type="module">'],
];
for (const [from, to] of replacements) {
  if (!html.includes(from)) throw new Error('请检查 NetDash 静态适配项 ' + from);
  html = html.replaceAll(from, () => to);
}
writeFileSync(out + '/dashboard.html', html);

// 静态版打包与应用一致的页面组件和 Tailwind 样式，替换 Next.js 路由及服务端入口。
async function buildConsole() {
  const requireFromProject = createRequire(resolve('package.json'));
  const postcss = requireFromProject(
    requireFromProject.resolve('postcss', {
      paths: [requireFromProject.resolve('@tailwindcss/postcss')],
    }),
  );
  const from = resolve('src/app/globals.css');
  const css = await postcss([tailwind()]).process(readFileSync(from, 'utf8'), { from });
  writeFileSync(out + '/globals.css', css.css);
  const { metafile } = await build({
    entryPoints: ['scripts/pages/console.jsx'],
    outfile: out + '/console.js',
    bundle: true,
    metafile: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    alias: {
      '@/app/admin/smart-home/floorplan/save-placements': resolve('scripts/pages/placements.js'),
      'next/navigation': resolve('scripts/pages/shell.jsx'),
      'next/link': resolve('scripts/pages/link.jsx'),
      'next/image': resolve('scripts/pages/image.jsx'),
      'next/dynamic': resolve('scripts/pages/dynamic.jsx'),
    },
    external: ['./fixture.js'],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'pages-routing',
        setup(builder) {
          builder.onLoad(
            { filter: /(?:dashboard|infrastructure|trace|floorplan\/(?:view|share-button)|network-tools)\.tsx$/ },
            ({ path }) => ({
              loader: 'tsx',
              contents: readFileSync(path, 'utf8')
                .replace(/"\/netdash-v2\/index.html\?v=\d+"/, '"./dashboard.html"')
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

  const files = [
    '.nojekyll',
    'manifest.webmanifest',
    'icon-192.png',
    'icon-512.png',
    'index.html',
    'dashboard.html',
    'globals.css',
    'console.css',
    'console.js',
    'icon.svg',
    'apple-touch-icon.png',
    'fixture.js',
    'LICENSE',
    'LICENSE.txt',
  ];
  const entries = readdirSync(out, { withFileTypes: true });
  if (entries.length !== files.length || entries.some((entry) => !entry.isFile() || !files.includes(entry.name))) {
    throw new Error('发布目录与静态资源清单不一致');
  }
}

void buildConsole().catch((error) => {
  console.error('构建 Pages 演示失败', error);
  process.exitCode = 1;
});
