/** 从 public/icon.svg 生成浏览器、主屏幕与可遮罩应用图标。 */
import { readFile, writeFile } from 'node:fs/promises';

import sharp from 'sharp';

const root = new URL('../', import.meta.url);
const icon = await readFile(new URL('public/icon.svg', root), 'utf8');
const maskable = icon
  .replace('width="64" height="64">', 'width="512" height="512">\n  <rect width="64" height="64" fill="#FFFFFF"/>\n  <g transform="translate(11 11) scale(.65625)">')
  .replace('</svg>', '  </g>\n</svg>');
const png = (svg, size) => sharp(Buffer.from(svg), { density: 576 }).resize(size, size).png().toBuffer();
await writeFile(new URL('public/icon-maskable.svg', root), maskable);
// 主屏幕图标使用带底色的版本并输出 RGB，避免系统将透明区域显示为黑色。
for (const [name, size] of [['apple-touch-icon', 180], ['icon-192', 192], ['icon-512', 512]]) {
  const image = sharp(Buffer.from(maskable)).resize(size, size).removeAlpha();
  await writeFile(new URL('public/' + name + '.png', root), await image.png().toBuffer());
}

// ICO 目录指向各自尺寸的 PNG，避免浏览器在标签页中缩小大图。
const sizes = [16, 32, 48, 64, 256];
const images = await Promise.all(sizes.map(size => png(icon, size)));
const directory = Buffer.alloc(6 + 16 * images.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(images.length, 4);
let offset = directory.length;
images.forEach((image, i) => {
  const entry = 6 + 16 * i;
  directory[entry] = directory[entry + 1] = sizes[i] % 256;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(image.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += image.length;
});
await writeFile(new URL('src/app/favicon.ico', root), Buffer.concat([directory, ...images]));
