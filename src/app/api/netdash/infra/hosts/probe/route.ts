import { NextRequest } from 'next/server';

import { handleCORS } from '@/app/api/cors-handler';
import { requireNetDashScope } from '@/app/server/auth/netdash-guard.server';
import { finishInfraEnrollment, prepareInfraEnrollment } from '@/app/server/netdash-infra-enrollment.server';
import { testInfraHostConnection } from '@/app/server/netdash-infra.server';
import { scanSshHostKey } from '@/app/server/netdash-infra-ssh.server';
import { CORS_HEADERS, ERROR, SUCCESS } from '@/app/utils';

import type { InfraHostInput } from '@/app/types/netdash-infra.type';

const HEADERS = { ...CORS_HEADERS, 'Cache-Control': 'private, no-store' };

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

interface ProbePayload {
  mode?: 'scan-key' | 'test-connection' | 'prepare-enrollment' | 'finish-enrollment';
  enrollmentId?: string;
  confirmedFingerprint?: boolean;
  host?: string;
  port?: number;
  hostId?: string;
  draft?: InfraHostInput;
}

/**
 * @swagger
 * /api/netdash/infra/hosts/probe:
 *   post:
 *     summary: 扫描 SSH 指纹、测试连接或生成与验证一键接入命令（需要 admin:settings 权限）
 *     tags: [NetDash]
 */
export async function POST(request: NextRequest): Promise<Response> {
  const guard = await requireNetDashScope(request.headers, 'admin:settings');
  if (!guard.ok) return guard.response;
  if (guard.ctx.principal === 'session' && !isSameOrigin(request)) {
    return ERROR({ message: '只允许同源请求' }, { status: 403, headers: HEADERS });
  }
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return ERROR({ message: '请求内容必须是 JSON' }, { status: 415, headers: HEADERS });
  }

  let body: ProbePayload;
  try {
    body = (await request.json()) as ProbePayload;
  } catch {
    return ERROR({ message: '请求体不是有效 JSON' }, { status: 400, headers: HEADERS });
  }

  try {
    if (body.mode === 'prepare-enrollment' && body.draft) {
      return SUCCESS(await prepareInfraEnrollment(body.draft), { headers: HEADERS });
    }
    if (body.mode === 'finish-enrollment' && body.draft && body.enrollmentId) {
      if (body.confirmedFingerprint !== true) {
        return ERROR({ message: '请核对目标主机指纹' }, { status: 400, headers: HEADERS });
      }
      return SUCCESS(await finishInfraEnrollment(body.enrollmentId, body.draft), { headers: HEADERS });
    }
    if (body.mode === 'scan-key') {
      const scan = await scanSshHostKey(body.host ?? '', body.port ?? 22);
      return SUCCESS(scan, { headers: HEADERS });
    }
    if (body.mode === 'test-connection') {
      const result = await testInfraHostConnection({ hostId: body.hostId, draft: body.draft });
      return SUCCESS(result, { headers: HEADERS });
    }
    return ERROR({ message: '不支持的探测模式' }, { status: 400, headers: HEADERS });
  } catch (error) {
    const message = error instanceof Error ? error.message : '主机探测失败';
    return ERROR({ message }, { status: 400, headers: HEADERS });
  }
}

export function OPTIONS(): Response {
  return handleCORS();
}
