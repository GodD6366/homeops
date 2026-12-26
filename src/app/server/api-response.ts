import { randomUUID } from 'node:crypto';

/**
 * v1 API 统一响应格式（PLAN 阶段四）：`{ data }` / `{ error, requestId }`。
 * requestId 同时写入 `X-Request-Id` 响应头。
 */

export function newRequestId(): string {
  return randomUUID().slice(0, 8);
}

export function apiSuccess(data: unknown, options: ResponseInit = {}): Response {
  const requestId = newRequestId();
  return Response.json(
    { data, requestId },
    {
      ...options,
      headers: { ...(options.headers as Record<string, string> | undefined), 'X-Request-Id': requestId },
    },
  );
}

export function apiError(
  status: number,
  message: string,
  details: unknown = null,
  options: ResponseInit = {},
): Response {
  const requestId = newRequestId();
  return Response.json(
    {
      error: { message, ...(details !== null ? { details } : {}) },
      requestId,
    },
    {
      status,
      ...options,
      headers: { ...(options.headers as Record<string, string> | undefined), 'X-Request-Id': requestId },
    },
  );
}
