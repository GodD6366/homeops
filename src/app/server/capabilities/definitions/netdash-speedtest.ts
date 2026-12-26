import { z } from 'zod';

import { applyAppConfigEnvOverrides } from '@/app/server/app-config.server';
import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import {
  getSpeedtestDashboard,
  runProxySpeedtest,
  runWanSpeedtest,
  saveSpeedtestConfig,
} from '@/app/server/netdash-speedtest.server';

const speedtestStatusSchema = z.object({
  mode: z.enum(['all', 'wan', 'lan', 'proxy']).default('all'),
  limit: z.number().int().min(1).max(100).default(10),
});

const speedtestRunSchema = z.object({
  mode: z.enum(['wan', 'proxy']).default('wan'),
  serverId: z.string().trim().regex(/^\d{1,12}$/).optional(),
  node: z.string().trim().max(128).optional(),
  streams: z.number().int().min(1).max(8).optional(),
  source: z.enum(['cloudflare', 'vultr', 'cachefly']).optional(),
  confirm: confirmField('主动测速会占用宽带带宽并写入测速历史，必须显式确认，值为 CONFIRM'),
});

const speedtestConfigSchema = z.object({
  scheduleEnabled: z.boolean().optional(),
  scheduleIntervalMinutes: z.number().int().min(30).max(10_080).optional(),
  preferredServerId: z.string().trim().max(12).optional(),
  preferredRegions: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
  minDownloadMbps: z.number().positive().max(100_000).nullable().optional(),
  minUploadMbps: z.number().positive().max(100_000).nullable().optional(),
  maxLatencyMs: z.number().positive().max(10_000).nullable().optional(),
  alertEnabled: z.boolean().optional(),
  alertCooldownMinutes: z.number().int().min(5).max(10_080).optional(),
  alertOnManual: z.boolean().optional(),
  historyLimit: z.number().int().min(20).max(500).optional(),
  proxyGroup: z.string().trim().max(128).optional(),
  proxySource: z.enum(['cloudflare', 'vultr', 'cachefly']).optional(),
  proxyStreams: z.number().int().min(1).max(8).optional(),
});

/**
 * 内置网络测速能力定义（复用既有 netdash 域与 netdash:read / netdash:write 权限）。
 */
export const netdashSpeedtestCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash',
    verb: 'speedtest_status',
    title: '网络测速状态与历史',
    description: '读取内置外网 / 内网 / 代理测速配置、定时状态、最近结果与历史记录（只读，不触发测速）。',
    inputSchema: speedtestStatusSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const { mode, limit } = params as z.infer<typeof speedtestStatusSchema>;
      return getSpeedtestDashboard({ mode, limit, canEdit: false });
    },
  },
  {
    domain: 'netdash',
    verb: 'speedtest_run',
    title: '执行内置按需测速',
    description: '使用内置 Go 测速引擎执行一次外网（WAN）或代理（Proxy）按需测速并保存历史记录。',
    inputSchema: speedtestRunSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    confirmLabel: '按需测速会短时占用宽带带宽，必须显式确认',
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      const input = params as z.infer<typeof speedtestRunSchema>;
      if (input.mode === 'proxy') {
        return runProxySpeedtest({
          node: input.node,
          streams: input.streams,
          source: input.source,
          trigger: 'capability',
        });
      }
      return runWanSpeedtest({
        serverId: input.serverId,
        trigger: 'capability',
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'speedtest_config_update',
    title: '更新内置测速配置',
    description: '更新内置测速的定时策略、达标阈值、Bark 告警设置、首选节点或代理策略组配置。',
    inputSchema: speedtestConfigSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async ({ params }) => {
      await applyAppConfigEnvOverrides();
      return saveSpeedtestConfig(params);
    },
  },
];
