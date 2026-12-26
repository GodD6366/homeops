import { randomUUID } from 'node:crypto';

import type { DatabaseClient } from '@/app/server/repositories/types';

/**
 * 认证领域 Repository：Better Auth 的 User/Account 行由本层维护
 * （User/Session/Account/Verification 的运行时读写由 Better Auth Prisma Adapter 负责）。
 */

export interface AuthUserRecord {
  id: string;
  username: string | null;
  email: string;
}

export class AuthRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * 以用户名+密码创建用户：User（内部邮箱 `${username}@local.invalid`）
   * + credential Account（password 存 scrypt 散列），与 Better Auth 登录约定一致。
   */
  async createUserWithPassword(params: {
    username: string;
    email: string;
    passwordHash: string;
  }): Promise<AuthUserRecord> {
    const userId = randomUUID();
    await this.db.user.create({
      data: {
        id: userId,
        username: params.username,
        displayUsername: params.username,
        email: params.email,
        emailVerified: true,
      },
    });
    await this.db.account.create({
      data: {
        id: randomUUID(),
        userId,
        providerId: 'credential',
        accountId: userId,
        password: params.passwordHash,
      },
    });
    return { id: userId, username: params.username, email: params.email };
  }

  async getUserByUsername(username: string): Promise<AuthUserRecord | null> {
    const row = await this.db.user.findUnique({
      where: { username },
      select: { id: true, username: true, email: true },
    });
    return row;
  }

  async countUsers(): Promise<number> {
    return this.db.user.count();
  }

  /** 删除用户（Session/Account 级联删除）。 */
  async deleteUser(id: string): Promise<void> {
    await this.db.user.deleteMany({ where: { id } });
  }
}
