export interface AiUsageVehicle {
  groupId: number;
  accountId: number;
  name: string;
  platform: string;
  available: boolean;
  automaticEligible: boolean;
  /** 所属共享池；null 表示未加入，不能借入或借出。 */
  poolId: string | null;
  poolName: string | null;
  reason: string | null;
  remaining: number | null;
  resetsAt: number | null;
  observedAt: number | null;
}

export interface AiUsageKeyEvent {
  at: number;
  kind: string;
  from: number;
  to: number;
  message: string;
}

export interface AiUsageManagedKey {
  id: number;
  name: string;
  status: string;
  currentGroupId: number | null;
  homeGroupId: number | null;
  /** 原车已写入策略；未保存时 homeGroupId 只是当前所在车辆的临时显示。 */
  homeSaved: boolean;
  enabled: boolean;
  state: string;
  message: string | null;
  updatedAt: number | null;
  history: AiUsageKeyEvent[];
  /** 最近一次使用 IP（sub2api last_used_ip；无记录为 null） */
  lastUsedIp: string | null;
  /** 最近一次使用时间（毫秒；无记录为 null） */
  lastUsedAt: number | null;
}

/** IP 分组里的单个 Key（只保留展示所需字段）。 */
export interface AiUsageIpKey {
  id: number;
  name: string;
  status: string;
  currentGroupId: number | null;
  lastUsedAt: number | null;
}

/** 近 7 天内按 Key 最近使用 IP 汇总的一组 Key。 */
export interface AiUsageIpGroup {
  ip: string;
  /** 组内最新一次使用时间（毫秒） */
  lastUsedAt: number | null;
  keys: AiUsageIpKey[];
}

export interface AiUsageManagementData {
  autoSwitchThresholdPercent: number;
  sourceId: string;
  vehicles: AiUsageVehicle[];
  keys: AiUsageManagedKey[];
  /** 近 7 天按 IP 维度分组的 Key */
  ipGroups: AiUsageIpGroup[];
  /** 命中 IP 过滤规则、未参于归组的 Key 数 */
  ipGroupsIgnoredKeys: number;
  issues: string[];
  backgroundJobsEnabled: boolean;
}
