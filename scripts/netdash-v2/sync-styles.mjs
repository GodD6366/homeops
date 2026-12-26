// 从同一次 HomeLab OS 构建提取宿主共用的原版样式，避免在菜单和内嵌页面之间复制色值。
import { appendFile, readFile, writeFile } from 'node:fs/promises';

const styles = await readFile('src/styles/unifi-v5.css', 'utf8');
const tokens = await readFile('src/styles/tokens.css', 'utf8');
const index = await readFile('src/index.css', 'utf8');

function section(source, from, until) {
  const start = source.indexOf(from);
  const end = source.indexOf(until, start);
  if (start === -1 || end === -1) throw new Error('HomeLab OS 样式结构已变化，请检查 ' + from);
  return source.slice(start, end).trimEnd();
}

const dark = section(tokens, '.dark {', '\n}').slice('.dark {'.length);
// 让键盘焦点只落在组合框外侧，宿主和内嵌页面共用同一份样式。
const searchFocus = `.u5-search:focus-within {
  border-color: var(--u5-blue);
  box-shadow: 0 0 0 2px var(--u5-blue-soft);
}

.u5-search input:focus {
  outline: none;
  box-shadow: none;
}`;
await appendFile('src/index.css', '\n' + searchFocus + '\n');
const result = [
  '/* HomeLab OS · MIT · 由 scripts/netdash-v2/sync-styles.mjs 生成，勿手改 */',
  tokens.replaceAll('.dark', '[data-theme="dark"]').replaceAll('.light', '[data-theme="light"]'),
  '@media (prefers-color-scheme: dark) {\n:root:not([data-theme]) {' + dark + '\n}\n}',
  'body {\n  ' + section(index, 'font-family:', '  min-height:') + '\n}',
  section(styles, '.u5-mono {', '/* Desktop & iPad'),
  section(styles, '.u5-topbar {', '/* Desktop Fixed 50px'),
  section(styles, '/* Independent vertical scroll containers', '.u5-swap {').replace(/\/\*[^*]*\*\/\s*$/u, ''),
  searchFocus,
].join('\n\n');
await writeFile(new URL('../../src/app/homelab.css', import.meta.url), result.trimEnd() + '\n');
