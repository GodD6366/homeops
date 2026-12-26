export const enum ESmsType {
  /**
   * 未知类型
   */
  UNKNOW = 'unknow',
  /**
   * 未知类型
   */
  LIMIT = 'limit',
  /**
   * 验证码
   */
  VERIFY = 'verify',
  /**
   * 取件码
   */
  PICK = 'pick',
}

export type TAIResult =
  | {
      type: ESmsType.PICK;
      address: string;
      code: string;
    }
  | {
      type: ESmsType.VERIFY;
      platform: string;
      code: string;
    }
  | {
      type: ESmsType.UNKNOW;
    };
