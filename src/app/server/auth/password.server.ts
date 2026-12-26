import { hashPassword as hashWithScrypt, verifyPassword as verifyWithScrypt } from 'better-auth/crypto';

/** 密码散列（scrypt）：仅存散列值，绝不保存明文。 */
export function hashPassword(password: string): Promise<string> {
  return hashWithScrypt(password);
}

/** 校验密码与散列。 */
export function verifyPassword(params: { hash: string; password: string }): Promise<boolean> {
  return verifyWithScrypt(params);
}
