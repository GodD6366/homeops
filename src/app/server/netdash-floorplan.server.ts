import { z } from 'zod';

import { getRepositories } from '@/app/server/repositories';
import { decryptSecret, encryptSecret, isEncryptedSecret } from '@/app/server/security/config-encryption.server';

const KEY = 'netdash-private-floorplan';
const coordinate = z.number().finite();
const point = z.tuple([coordinate, coordinate]);
const pins = z.record(z.string().min(1).max(100), z.object({ x: coordinate, y: coordinate }));
const segment = z.object({ x1: coordinate, x2: coordinate, y1: coordinate, y2: coordinate });

/** 只保留渲染所需的 v1 字段，丢弃导入文件中的来源及其他元数据。 */
export const floorplanSchema = z.object({
  layout: z.object({
    version: z.literal(1),
    widthMm: coordinate.positive().max(500_000),
    heightMm: coordinate.positive().max(500_000),
    outline: z.array(point).min(3).max(2048),
    rooms: z.array(z.object({
      id: z.string().min(1), name: z.string().min(1), poly: z.array(point).min(3),
      labelPos: point, probePos: point, tint: z.string().optional(),
      adjacent: z.array(z.string()).optional(), excludeFromCoverage: z.boolean().optional(),
      referenceGrade: z.string().optional(),
    })).max(256),
    walls: z.array(segment.extend({ kind: z.enum(['load-bearing', 'exterior', 'partition', 'glass']) })).max(4096),
    doors: z.array(segment).optional(),
    links: z.array(z.object({ source: z.string(), target: z.string(), viaY: coordinate, viaX: coordinate.optional() })).optional(),
    apAddresses: z.record(z.string(), z.string()).optional(),
    controllerId: z.string().optional(),
    defaultApPins: pins.optional(),
    gatewayPin: z.object({ x: coordinate, y: coordinate }).optional(),
  }),
  pins,
});

export async function readFloorplan() {
  const value = await getRepositories().appConfig.getJson(KEY);
  if (value === null) return null;
  if (typeof value !== 'string' || !isEncryptedSecret(value)) throw new Error('户型存储格式错误');
  return floorplanSchema.parse(JSON.parse(decryptSecret(value)));
}

export async function saveFloorplan(input: z.input<typeof floorplanSchema>) {
  const encrypted = encryptSecret(JSON.stringify(floorplanSchema.parse(input)));
  if (!isEncryptedSecret(encrypted)) throw new Error('保存私有户型需要加密密钥');
  await getRepositories().appConfig.upsertJson(KEY, encrypted);
}

export async function deleteFloorplan() {
  await getRepositories().appConfig.delete(KEY);
}
