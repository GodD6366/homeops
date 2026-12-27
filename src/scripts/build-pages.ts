import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { build } from 'esbuild';
import { House } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { GROUPS } from '@/app/components/homeops-navigation';
import { describeCapability, getCapabilityRegistry } from '@/app/server/capabilities';
import { MCP_PROTOCOL_VERSION } from '@/app/server/capabilities/mcp.server';
import { FEATURE_DEFINITIONS } from '@/app/server/features/manifest';
import { visitorPlan } from '@/app/server/smart-home/floorplan-share';
import { createDemoData } from '@/scripts/demo-data';

const out = 'dist/pages';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const path of ['index.html', 'demo.js', 'console.html']) {
  copyFileSync('scripts/pages/' + path, out + '/' + path);
}
// 外层菜单和嵌入的控制台使用同一套系统主题与导航样式。
writeFileSync(out + '/demo.css', [
  readFileSync('src/app/homelab.css', 'utf8'),
  readFileSync('scripts/pages/demo.css', 'utf8'),
].join('\n'));
copyFileSync('public/icon.svg', out + '/icon.svg');
copyFileSync('public/apple-touch-icon.png', out + '/apple-touch-icon.png');
copyFileSync('LICENSE', out + '/LICENSE');
const notices = ['three', 'react', 'react-dom', 'lucide-react'].map(
  (name) => name + '\n' + readFileSync('node_modules/' + name + '/LICENSE', 'utf8'),
);
writeFileSync(
  out + '/LICENSE.txt',
  [readFileSync('public/netdash-v2/LICENSE.txt', 'utf8'), ...notices].join('\n\n'),
);
writeFileSync(out + '/.nojekyll', '');
const fixture = createDemoData(Date.UTC(2026, 0, 1));
const groups = GROUPS.filter((group) => group.id !== 'plugins').map((group) => ({
  id: group.id,
  label: group.label,
  items: group.items.map(({ label, href, icon, tabs, feature }) => ({
    label,
    href,
    tabs,
    feature,
    icon: renderToStaticMarkup(createElement(icon, { size: 17 })),
  })),
}));
// 仅导出公开的参数结构和说明。禁止执行 handler、查询实例或复制插件配置。
const capabilities = getCapabilityRegistry()
  .list()
  .filter(({ feature }) => !feature || FEATURE_DEFINITIONS[feature].kind === 'core')
  .map(describeCapability);
const data = {
  ...fixture,
  homeIcon: renderToStaticMarkup(createElement(House, { size: 17 })),
  groups,
  capabilities,
  protocol: MCP_PROTOCOL_VERSION,
  visitor: visitorPlan(fixture.house.plan),
};
writeFileSync(out + '/fixture.js', 'const fixture = ' + JSON.stringify(data) + ';\nexport default fixture;\n');

// 仅修改发布副本。上游嵌入页使用宿主的绝对路由，Pages 用片段路由保留项目子目录。
let html = readFileSync('public/netdash-v2/index.html', 'utf8');
const bridge = readFileSync('scripts/pages/bridge.js', 'utf8');
// 窄屏下为户型工具栏的点测按钮留出空间。
const narrowToolbar =
  '@media(max-width:360px){.flex.justify-between>.u5-capsule-seg>button{padding-inline:5px!important}}';
const replacements = [
  ['<style>', '<style>@layer demo{' + narrowToolbar + '}</style><style>'],
  ["connect-src 'self'", "connect-src 'none'"],
  ['window.parent.location', 'window.parent.demoLocation'],
  ['window.parent.history', 'window.parent.demoHistory'],
  ['location.replace("/admin/netdash/v2")', 'location.replace("./")'],
  ['拖动 AP 同步到数据库', '拖动 AP 试试，刷新页面即可还原'],
  ['确定从数据库删除户型和点位？', '清空演示户型和点位？刷新页面即可还原。'],
  ['仅管理员可导入 JSON。户型和点位加密保存到当前实例数据库。', '演示仅在当前页面生效，请勿导入私人户型。'],
  ['<script type="module">', '<script>' + bridge + '</script><script type="module">'],
];
for (const [from, to] of replacements) {
  if (!html.includes(from)) throw new Error('请检查 NetDash 静态适配项 ' + from);
  html = html.replaceAll(from, () => to);
}
writeFileSync(out + '/dashboard.html', html);

// 静态版复用应用内的 Three.js 场景、图层、控制面板和只读访客页。
void build({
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
    ...Object.fromEntries(
      ['next/image', 'next/navigation', '@/app/components/AdminConsoleShell'].map((key) => [
        key,
        resolve('scripts/pages/shell.jsx'),
      ]),
    ),
  },
  plugins: [
    {
      name: 'pages-share',
      setup(builder) {
        builder.onLoad({ filter: /share-button\.tsx$/ }, ({ path }) => ({
          loader: 'tsx',
          contents: readFileSync(path, 'utf8')
            .replace(
              "new URL('/share/floorplan#' + link.token, window.location.origin)",
              "new URL('./?visit#' + link.token, window.location.href)",
            )
            .replace(
              '免登录 · 全部图层只读，含施工照片、布线、设备名称和网络接入信息',
              '本浏览器只读预览 · 保持演示页开启',
            ),
        }));
      },
    },
  ],
}).then(({ metafile }) => {
  const serverInput = Object.keys(metafile.inputs).find((path) =>
    path.startsWith('src/app/server/') || path.startsWith('src/generated/') || path.endsWith('.server.ts'));
  if (serverInput) throw new Error('浏览器包引入了服务端代码 ' + serverInput);

  const files = ['.nojekyll', 'index.html', 'console.html', 'dashboard.html', 'demo.css', 'demo.js',
    'console.css', 'console.js', 'icon.svg', 'apple-touch-icon.png', 'fixture.js', 'LICENSE', 'LICENSE.txt'];
  const entries = readdirSync(out, { withFileTypes: true });
  if (entries.length !== files.length || entries.some(entry => !entry.isFile() || !files.includes(entry.name))) {
    throw new Error('发布目录与静态资源清单不一致');
  }
}).catch((error) => {
  console.error('构建 Pages 演示失败', error);
  process.exitCode = 1;
});
