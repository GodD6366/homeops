import { NextRequest } from 'next/server';
import { z } from 'zod';

import { handleCORS } from '@/app/api/cors-handler';
import { streamInfraOverview } from '@/app/api/netdash/infra/overview-stream';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import {
  executeInfraDockerAction,
  getInfraDockerContainerDetail,
  getInfraDockerContainerLogs,
  getInfraDockerOverview,
} from '@/app/server/netdash-infra.server';
import { DOCKER_CONTAINER_ID_PATTERN } from '@/app/server/netdash-infra-ssh.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

import type { DockerHostSnapshot } from '@/app/types/netdash-infra.type';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

const dockerActionSchema = z.object({
  hostId: z.string().trim().min(1).max(64),
  containerId: z.string().trim().regex(DOCKER_CONTAINER_ID_PATTERN, '容器标识格式无效'),
  containerName: z.string().trim().max(128).optional(),
  action: z.enum(['start', 'stop', 'restart']),
  reason: z.string().trim().max(500).optional(),
  confirm: z.literal('CONFIRM'),
});

function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/**
 * @swagger
 * /api/netdash/infra/docker:
 *   get:
 *     summary: 读取 Docker 主机容器/资源/镜像，或查询单个容器详情与日志
 *     description: 概览请求可用 Accept 选择 application/x-ndjson，逐台接收预览后再接收完整快照。
 *     tags: [NetDash]
 */
export async function GET(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:read');
  if (!guard.ok) return guard.response;
  try {
    const params = request.nextUrl.searchParams;
    const hostId = params.get('hostId')?.trim() || undefined;
    const containerId = params.get('containerId')?.trim() || undefined;
    const detail = params.get('detail')?.trim() || '';
    const forceRefresh = params.get('refresh') === '1';

    if (detail === 'inspect') {
      if (!hostId || !containerId) {
        return ERROR({ message: '查询容器详情需要 hostId 和 containerId' }, { status: 400, headers: HEADERS });
      }
      const data = await getInfraDockerContainerDetail(hostId, containerId);
      return SUCCESS(data, { headers: HEADERS });
    }

    if (detail === 'logs') {
      if (!hostId || !containerId) {
        return ERROR({ message: '读取容器日志需要 hostId 和 containerId' }, { status: 400, headers: HEADERS });
      }
      const tail = Number(params.get('tail') ?? 100);
      const since = params.get('since')?.trim() || null;
      const data = await getInfraDockerContainerLogs(hostId, containerId, { tail, since });
      return SUCCESS(data, { headers: HEADERS });
    }

    if (request.headers.get('accept') === 'application/x-ndjson') {
      return streamInfraOverview<DockerHostSnapshot>(onPreview => getInfraDockerOverview({ hostId, forceRefresh, onPreview }));
    }
    const data = await getInfraDockerOverview({ hostId, forceRefresh });
    return SUCCESS(data, { headers: HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : '读取 Docker 信息失败';
    const status = /无效|未找到|需要|未启用/.test(message) ? 400 : 502;
    return ERROR({ message }, { status, headers: HEADERS });
  }
}

/**
 * @swagger
 * /api/netdash/infra/docker:
 *   post:
 *     summary: 受控启停或重启单个 Docker 容器（需要 netdash:write 权限与 CONFIRM 确认）
 *     tags: [NetDash]
 */
export async function POST(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'netdash:write');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !guard.ctx.isOwner) {
    return ERROR({ message: '仅管理员可执行容器启停操作' }, { status: 403, headers: HEADERS });
  }
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: HEADERS });
  }

  let parsedBody: z.infer<typeof dockerActionSchema>;
  try {
    const raw = await request.json();
    const parsed = dockerActionSchema.safeParse(raw);
    if (!parsed.success) {
      return ERROR({ message: '容器操作参数无效或缺少显式确认 (CONFIRM)' }, { status: 400, headers: HEADERS });
    }
    parsedBody = parsed.data;
  } catch {
    return ERROR({ message: '请求体不是有效 JSON' }, { status: 400, headers: HEADERS });
  }

  try {
    const actor = guard.ctx.tokenName ?? guard.ctx.username ?? 'admin';
    const result = await executeInfraDockerAction({
      hostId: parsedBody.hostId,
      containerId: parsedBody.containerId,
      containerName: parsedBody.containerName,
      action: parsedBody.action,
      actor,
      reason: parsedBody.reason,
    });
    return SUCCESS(result, { headers: HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : '执行容器操作失败';
    return ERROR({ message }, { status: 502, headers: HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
