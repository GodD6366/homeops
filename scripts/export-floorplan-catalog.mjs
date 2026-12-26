import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const library = join(root, 'packages/openhome-3d');

// Compile into a fresh directory. Local scenes, credentials and stale build files stay out.
async function exportCatalog() {
  const { name, version, license, peerDependencies } = JSON.parse(
    await readFile(join(library, 'package.json'), 'utf8'),
  );
  const work = join(root, '.data');
  await mkdir(work, { recursive: true });
  const folder = await mkdtemp(join(work, 'three-models-'));
  execFileSync(process.execPath, [
    join(root, 'node_modules/typescript/bin/tsc'), '-p', library, '--outDir', join(folder, 'dist'),
  ], { stdio: 'inherit' });
  const metadata = {
    name, version, private: true, type: 'module', license, peerDependencies,
    exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' } },
  };
  await writeFile(join(folder, 'package.json'), JSON.stringify(metadata, null, 2) + '\n');
  await copyFile(join(library, 'LICENSE'), join(folder, 'LICENSE'));
  await writeFile(join(folder, 'README.md'), [
    '# openhome-3d', '',
    'Prebuilt ESM and declarations. Install the matching three peer dependency.',
    'Source, modeling instructions and examples: https://github.com/GodD6366/openhome-3d',
    'Use is subject to the included MITNC-1.0 license.', '',
  ].join('\n'));
  process.stdout.write(folder + '\n');
}

exportCatalog().catch(error => {
  console.error('导出模型失败。请先运行 git submodule update --init --recursive 和 pnpm install --frozen-lockfile', error);
  process.exitCode = 1;
});
