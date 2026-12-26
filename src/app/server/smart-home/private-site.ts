import { readFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';

import { getRepositories } from '@/app/server/repositories';
import { decryptSecret, isEncryptedSecret } from '@/app/server/security/config-encryption.server';

export const SITE_KEY = 'smart-home:site:v1';
export const MESH_KEY = SITE_KEY + ':mesh';
export const SITE_FILES = ['floorplan.json', 'interior.json', 'survey.json', 'network-bindings.json'] as const;
export const SITE_DIRECTORY = join(process.cwd(), '.data', 'netdash-v2');
export const siteSchema = z.strictObject({
  version: z.literal(1),
  connection: z.strictObject({
    url: z.url({ protocol: /^https?$/ }), token: z.string().min(1), areas: z.string(),
  }),
  files: z.partialRecord(z.enum(SITE_FILES), z.string()),
  frames: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
});

const runtime = globalThis as typeof globalThis & { __smartHomeSite?: z.infer<typeof siteSchema> };

const meshSchema = z.strictObject({
  homeOrigin: z.string(),
  origin: z.url({ protocol: /^https?$/ }),
  useXiaomiPassword: z.boolean(),
});

/** 只接受单独签入加密存档的根地址，且必须与本户型的主节点一致。绝不从图纸推断登录地址。 */
export function validateSiteMesh(site: z.infer<typeof siteSchema>, raw: unknown) {
  const config = meshSchema.parse(raw);
  const url = new URL(config.origin);
  const plan = z.object({
    controllerId: z.string(), apAddresses: z.record(z.string(), z.string()),
  }).parse(JSON.parse(site.files['floorplan.json'] ?? '{}'));
  if (config.homeOrigin !== new URL(site.connection.url).origin ||
      url.href !== url.origin + '/' || !isIPv4(url.hostname) ||
      !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname) ||
      url.hostname !== plan.apAddresses[plan.controllerId]) throw new Error('Mesh 节点与户型不符');
  return { ...config, origin: url.origin };
}

// 只有独立的导入命令在校验阶段读取本地素材。
let importing = false;
export function beginSiteImport() { importing = true; }
export function isDemoHome() {
  return process.env.HOMEOPS_DEMO === '1' && process.env.DATABASE_PROVIDER === 'sqlite' &&
    process.env.DATABASE_URL === 'file:' + join(process.cwd(), '.data', 'demo', 'demo.db');
}
export async function loadPrivateSite() {
  runtime.__smartHomeSite = undefined;
  if (isDemoHome()) return;
  try {
    const stored = await getRepositories().appConfig.getJson(SITE_KEY);
    if (typeof stored !== 'string' || !isEncryptedSecret(stored)) return;
    runtime.__smartHomeSite = siteSchema.parse(JSON.parse(decryptSecret(stored)));
  } catch {
    console.error('[smart-home] 无法读取加密户型配置，请检查配置密钥');
    return;
  }
  // 显式环境配置优先，禁止将环境里的独立 Mesh 密码与存档里的地址拼接。
  if (process.env.NETDASH_MESH_URL !== undefined || process.env.NETDASH_MESH_PASSWORD !== undefined ||
      process.env.NETDASH_MESH_USE_XIAOMI_PASSWORD !== undefined) return;
  try {
    const mesh = await getRepositories().appConfig.getJson(MESH_KEY);
    if (typeof mesh !== 'string' || !isEncryptedSecret(mesh)) return;
    const config = validateSiteMesh(runtime.__smartHomeSite, JSON.parse(decryptSecret(mesh)));
    process.env.NETDASH_MESH_URL = config.origin;
    process.env.NETDASH_MESH_USE_XIAOMI_PASSWORD = config.useXiaomiPassword ? 'true' : 'false';
  } catch {
    console.error('[smart-home] 无法加载该户型的 Mesh 配置');
  }
}

/** 地址与令牌只从同一份已解密的数据库配置取值。 */
export function homeSettings() {
  return runtime.__smartHomeSite?.connection;
}

export function hasHomeSettings() {
  const settings = homeSettings();
  return isDemoHome() || !!(settings?.url && settings.token);
}

export async function readPlanJson(name: typeof SITE_FILES[number]): Promise<unknown> {
  if (importing) return JSON.parse(await readFile(join(SITE_DIRECTORY, name), 'utf8'));
  if (name === 'floorplan.json' && isDemoHome()) return getRepositories().appConfig.getJson('demo-floorplan');
  if (name === 'floorplan.json' && !runtime.__smartHomeSite?.files[name]) {
    const { readFloorplan } = await import('@/app/server/netdash-floorplan.server');
    return (await readFloorplan())?.layout;
  }
  if (isDemoHome()) {
    const demo = await getRepositories().appConfig.getJson('demo-interior');
    if (demo && typeof demo === 'object' && !Array.isArray(demo)) return demo[name];
  }
  const data = runtime.__smartHomeSite?.files[name];
  if (!data) throw Object.assign(new Error('未导入可选数据'), { code: 'ENOENT' });
  return JSON.parse(data);
}

/** 施工照片按内容单独加密保存，普通户型请求不读取照片。 */
export async function readPlanFrame(id: string) {
  if (!/^[1-9](?:[frbl]|floor|roof)$/.test(id)) return null;
  const key = runtime.__smartHomeSite?.frames[id];
  if (importing) return new Uint8Array(await readFile(join(SITE_DIRECTORY, 'survey-frames', id + '.webp')));
  if (!key) return null;
  const stored = await getRepositories().appConfig.getJson(SITE_KEY + ':frame:' + key);
  if (typeof stored !== 'string' || !isEncryptedSecret(stored)) return null;
  return new Uint8Array(Buffer.from(decryptSecret(stored), 'base64'));
}
