import { z } from 'zod';

import { CapabilityError } from '@/app/server/capabilities/registry';
import { confirmField } from '@/app/server/capabilities/types';
import { applyDeviceLimits, deviceLimitSchema } from '@/app/server/netdash-device-limits.server';
import { executeOpenWrtUbus } from '@/app/server/netdash-openwrt.server';

import type { CapabilityDefinition } from '@/app/server/capabilities/types';

async function deviceLimits(change?: z.infer<typeof deviceLimitSchema>) {
  const result = await applyDeviceLimits(rpc => executeOpenWrtUbus(call => call(rpc)), change);
  if ('error' in result) throw new CapabilityError(502, result.error);
  return result;
}

const writeSchema = deviceLimitSchema.extend({ confirm: confirmField() });

export const deviceControlCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash', verb: 'device_limits', feature: 'netdash', scope: 'netdash:read',
    title: '设备直连限制', description: '按 MAC 读取直连 WAN 的上传、下载、并发连接和每秒新建连接限制。',
    inputSchema: z.strictObject({}),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: () => deviceLimits(),
  },
  {
    domain: 'netdash', verb: 'device_limits_set', feature: 'netdash', scope: 'netdash:write',
    title: '设置直连设备限制',
    description: '完整替换一台设备的直连 WAN 限制，速率单位 Mbps，每项为零代表不限。不会限制 Nikki 代理流量。',
    inputSchema: writeSchema,
    confirmLabel: '确认替换该设备的四项网络限制',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { mac, upload, download, connections, newPerSecond } = params as z.infer<typeof writeSchema>;
      return deviceLimits({ mac, upload, download, connections, newPerSecond });
    },
  },
];
