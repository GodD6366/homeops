import { z } from 'zod';

import { confirmField, type CapabilityDefinition } from '@/app/server/capabilities/types';
import { listPublicInfraHosts } from '@/app/server/netdash-infra-config.server';
import {
  executeInfraDockerAction,
  getInfraDockerContainerDetail,
  getInfraDockerContainerLogs,
  getInfraDockerOverview,
  getInfraDriveOverview,
  getInfraServersOverview,
} from '@/app/server/netdash-infra.server';
import { DOCKER_CONTAINER_ID_PATTERN, DOCKER_SINCE_PATTERN } from '@/app/server/netdash-infra-ssh.server';

import type { AuthContext } from '@/app/server/auth/guard.server';

/**
 * NetDash 多主机基础设施受限 MCP 能力定义。
 *
 * 安全边界：
 * - 复用 domain: 'netdash'、feature: 'netdash' 与 netdash:read / netdash:write 权限；
 * - 严禁接受任意命令或返回 SSH 私钥、API Token、容器环境变量；
 * - 存储能力严格只读；Docker 写能力仅限单容器 start/stop/restart 且强制 confirm="CONFIRM"。
 */

function infraActor(auth: AuthContext): string {
  return auth.tokenName ?? auth.username ?? 'mcp';
}

const optionalHostIdSchema = z.object({
  hostId: z.string().trim().min(1).max(64).optional().describe('可选，指定单个已配置主机 ID；不传则汇总全部已启用主机'),
});

const containerLookupSchema = z.object({
  hostId: z.string().trim().min(1).max(64).describe('目标 Docker 主机 ID（可先用 netdash_infra_hosts 查询）'),
  containerId: z.string().trim().regex(DOCKER_CONTAINER_ID_PATTERN, '容器 ID 或名称格式无效').describe('容器 ID 或容器名'),
});

const dockerLogsSchema = z.object({
  hostId: z.string().trim().min(1).max(64).describe('目标 Docker 主机 ID'),
  containerId: z.string().trim().regex(DOCKER_CONTAINER_ID_PATTERN, '容器 ID 或名称格式无效').describe('容器 ID 或容器名'),
  tail: z.number().int().min(1).max(200).default(80).describe('返回末尾日志行数（1–200，默认 80）'),
  since: z.string().trim().regex(DOCKER_SINCE_PATTERN, '仅支持如 15m / 1h / 24h').optional().describe('可选时间窗口，如 15m、1h、24h'),
});

const dockerActionSchema = z.object({
  hostId: z.string().trim().min(1).max(64).describe('目标 Docker 主机 ID'),
  containerId: z.string().trim().regex(DOCKER_CONTAINER_ID_PATTERN, '容器 ID 或名称格式无效').describe('容器 ID 或容器名'),
  action: z.enum(['start', 'stop', 'restart']).describe('受控动作：仅允许 start / stop / restart'),
  reason: z.string().trim().min(1).max(500).describe('操作原因（写入 NetDash 审计日志）'),
  confirm: confirmField('启停或重启 Docker 容器会影响业务可用性，必须显式确认，值为 CONFIRM'),
});

export const netdashInfraCapabilities: CapabilityDefinition[] = [
  {
    domain: 'netdash',
    verb: 'infra_hosts',
    title: '列出多主机基础设施节点',
    description: '返回已配置的服务器、Docker 宿主机与飞牛 NAS 节点清单（脱敏：不含私钥或 Token，仅含连接方式、能力开关与主机密钥指纹）。SSH 一键接入需在服务器管理页面由管理员完成。',
    inputSchema: z.object({}),
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: async () => {
      const hosts = await listPublicInfraHosts();
      return {
        total: hosts.length,
        enabled: hosts.filter((item) => item.enabled).length,
        hosts: hosts.map((item) => ({
          id: item.id,
          name: item.name,
          role: item.role,
          transport: item.transport,
          enabled: item.enabled,
          serviceHostTag: item.serviceHostTag,
          capabilities: item.capabilities,
          hasKnownHostKey: item.hasKnownHostKey,
          hostKeyFingerprint: item.hostKeyFingerprint,
        })),
      };
    },
  },
  {
    domain: 'netdash',
    verb: 'server_metrics',
    title: '查询多主机服务器监控指标',
    description: '只读获取已配置主机的 CPU、内存、系统负载、传感器温度、挂载卷使用率与在线延迟。',
    inputSchema: optionalHostIdSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { hostId } = params as z.infer<typeof optionalHostIdSchema>;
      return getInfraServersOverview({ hostId });
    },
  },
  {
    domain: 'netdash',
    verb: 'docker_overview',
    title: '查询 Docker 容器与镜像概览',
    description: '只读返回指定或全部 Docker 主机的引擎状态、容器运行状态、CPU/内存/网络资源、端口映射、挂载路径与镜像统计（不含容器环境变量）。',
    inputSchema: optionalHostIdSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { hostId } = params as z.infer<typeof optionalHostIdSchema>;
      return getInfraDockerOverview({ hostId });
    },
  },
  {
    domain: 'netdash',
    verb: 'docker_inspect',
    title: '查看单个 Docker 容器结构化详情',
    description: '只读查看容器的镜像、重启策略、健康检查、端口映射、挂载卷与网络 IP（已脱敏，绝不返回环境变量）。',
    inputSchema: containerLookupSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { hostId, containerId } = params as z.infer<typeof containerLookupSchema>;
      return getInfraDockerContainerDetail(hostId, containerId);
    },
  },
  {
    domain: 'netdash',
    verb: 'docker_logs',
    title: '读取受限 Docker 容器日志',
    description: '只读拉取指定容器最近 1–200 行日志（受长度与字符清洗限制，禁止执行任意命令）。',
    inputSchema: dockerLogsSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { hostId, containerId, tail, since } = params as z.infer<typeof dockerLogsSchema>;
      const result = await getInfraDockerContainerLogs(hostId, containerId, { tail, since, maxLines: 200 });
      // MCP 返回额外收紧单次负载上限（32 KB）
      const joined = result.lines.join('\n');
      if (Buffer.byteLength(joined, 'utf8') > 32_768) {
        let used = 0;
        const kept: string[] = [];
        for (let i = result.lines.length - 1; i >= 0; i -= 1) {
          const bytes = Buffer.byteLength(result.lines[i], 'utf8') + 1;
          if (used + bytes > 32_768) break;
          kept.push(result.lines[i]);
          used += bytes;
        }
        kept.reverse();
        return { ...result, lines: kept, truncated: true };
      }
      return result;
    },
  },
  {
    domain: 'netdash',
    verb: 'docker_action',
    title: '受控启停或重启 Docker 容器',
    description: '对指定主机上的单个容器执行 start、stop 或 restart（拒绝 rm/exec 等操作），强制 confirm="CONFIRM" 并落审计日志。',
    inputSchema: dockerActionSchema,
    scope: 'netdash:write',
    feature: 'netdash',
    confirmLabel: '启停或重启 Docker 容器会影响对应服务，必须显式确认',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    handler: async ({ params, auth }) => {
      const input = params as z.infer<typeof dockerActionSchema>;
      return executeInfraDockerAction({
        hostId: input.hostId,
        containerId: input.containerId,
        action: input.action,
        reason: input.reason,
        actor: infraActor(auth),
      });
    },
  },
  {
    domain: 'netdash',
    verb: 'drive_health',
    title: '只读监测飞牛/NAS 存储健康与容量',
    description: '严格只读获取飞牛 fnOS 与 NAS 主机的存储池、RAID 状态、卷容量、物理盘实时读写速率与 SMART 健康温度。',
    inputSchema: optionalHostIdSchema,
    scope: 'netdash:read',
    feature: 'netdash',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    handler: async ({ params }) => {
      const { hostId } = params as z.infer<typeof optionalHostIdSchema>;
      return getInfraDriveOverview({ hostId });
    },
  },
];
