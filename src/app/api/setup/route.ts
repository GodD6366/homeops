import { NextResponse } from 'next/server';

import { createOwner } from '@/app/server/auth/setup.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 首次初始化：第一个注册的账户即管理员（OWNER）。
 * OWNER 创建后注册入口永久关闭（createOwner 内部校验）。
 */
export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const username = typeof body?.username === 'string' ? body.username : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    const result = await createOwner({ username, password });
    return NextResponse.json({ success: true, code: 0, data: result });
  } catch (error) {
    return NextResponse.json(
      { success: false, code: 400, data: { message: error instanceof Error ? error.message : '初始化失败' } },
      { status: 400 },
    );
  }
}
