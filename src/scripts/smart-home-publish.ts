import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { getRepositories } from '@/app/server/repositories';
import { decryptSecret, encryptSecret, getEncryptionState, isEncryptedSecret } from '@/app/server/security/config-encryption.server';
import { readHomePlan, readSurveyPhoto } from '@/app/server/smart-home/floorplan';
import { beginSiteImport, MESH_KEY, SITE_DIRECTORY, SITE_FILES, SITE_KEY, siteSchema, validateSiteMesh } from '@/app/server/smart-home/private-site';

/** 独立发布 Mesh 只读连接。保持现有户型、分享链接和密码存储不变。 */
async function publishMesh() {
  if (!getEncryptionState().hasKey || !process.env.DATABASE_URL || !process.env.HA_BASE_URL ||
      !process.env.NETDASH_MESH_URL || process.env.NETDASH_MESH_PASSWORD) {
    throw new Error('缺少 Mesh 配置，独立密码只允许在容器内配置');
  }
  const repo = getRepositories().appConfig;
  const current = await repo.getJson(SITE_KEY);
  if (typeof current !== 'string' || !isEncryptedSecret(current)) throw new Error('请先发布户型');
  const site = siteSchema.parse(JSON.parse(decryptSecret(current)));
  const config = validateSiteMesh(site, {
    homeOrigin: new URL(process.env.HA_BASE_URL).origin,
    origin: process.env.NETDASH_MESH_URL,
    useXiaomiPassword: ['1', 'true'].includes(process.env.NETDASH_MESH_USE_XIAOMI_PASSWORD ?? ''),
  });
  if (!process.argv.includes('--apply')) return console.info('Mesh 配置校验通过，未写入');
  const content = JSON.stringify(config);
  await repo.upsertJson(MESH_KEY, encryptSecret(content));
  const saved = await repo.getJson(MESH_KEY);
  if (typeof saved !== 'string' || !isEncryptedSecret(saved) || decryptSecret(saved) !== content)
    throw new Error('Mesh 配置写入失败');
  console.info('Mesh 配置已加密写入并回读成功');
}

/** 只发布指定的私有资产。照片先按内容写入，最后一次切换索引，避免半套配置生效。 */
async function publish() {
  if (process.argv.includes('--mesh')) return publishMesh();
  if (!getEncryptionState().hasKey || !process.env.DATABASE_URL || !process.env.HA_BASE_URL || !process.env.HA_TOKEN)
    throw new Error('缺少数据库、配置密钥或 HA 配置');
  beginSiteImport();
  const plan = await readHomePlan();
  if (!plan?.items.length) throw new Error('缺少完整户型');
  const files: Partial<Record<typeof SITE_FILES[number], string>> = {};
  for (const name of SITE_FILES) {
    try {
      files[name] = JSON.stringify(JSON.parse(await readFile(join(SITE_DIRECTORY, name), 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || name === 'floorplan.json' || name === 'interior.json') throw error;
    }
  }
  if (files['survey.json'] && !plan.survey) throw new Error('施工图校验失败');
  const site = siteSchema.parse({
    version: 1, files, frames: {},
    connection: { url: process.env.HA_BASE_URL, token: process.env.HA_TOKEN.trim(), areas: process.env.HA_AREA_OVERRIDES || '{}' },
  });
  const repo = getRepositories().appConfig;
  const apply = process.argv.includes('--apply');
  const current = await repo.getJson(SITE_KEY);
  if (current !== null) {
    if (typeof current !== 'string' || !isEncryptedSecret(current)) throw new Error('配置格式异常');
    const previous = siteSchema.parse(JSON.parse(decryptSecret(current)));
    if (new URL(previous.connection.url).origin !== new URL(site.connection.url).origin)
      throw new Error('配置属于另一个实例');
  }
  const ids = new Set(plan.survey?.routes.flatMap(route => route.frames));
  for (const id of ids) {
    const frame = await readSurveyPhoto(id);
    if (!frame || Buffer.from(frame.subarray(8, 12)).toString() !== 'WEBP') throw new Error('施工图照片校验失败');
    const digest = createHash('sha256').update(frame).digest('hex');
    const key = SITE_KEY + ':frame:' + digest;
    const contents = Buffer.from(frame).toString('base64');
    if (apply) {
      if (await repo.getJson(key) === null) await repo.upsertJson(key, encryptSecret(contents));
      const value = await repo.getJson(key);
      if (typeof value !== 'string' || !isEncryptedSecret(value) || decryptSecret(value) !== contents)
        throw new Error('照片写入失败');
    }
    site.frames[id] = digest;
  }
  const content = JSON.stringify(site);
  if (apply) {
    await repo.upsertJson(SITE_KEY, encryptSecret(content));
    const value = await repo.getJson(SITE_KEY);
    if (typeof value !== 'string' || !isEncryptedSecret(value) || decryptSecret(value) !== content)
      throw new Error('配置写入失败');
  }
  console.info(apply ? '户型已加密写入并回读成功' : '户型校验通过，未写入', { models: plan.items.length, frames: ids.size });
}

publish().catch(() => {
  console.error('未能发布户型，请检查本地文件、HA 配置、数据库和配置密钥。');
  process.exitCode = 1;
});
