/** 共享池：只有同一个池里的车可以互相借车。 */

export interface SharePoolRef {
  id: string;
  name: string;
}

/** 配置里的 poolId 必须还能在共享池列表中找到，否则视为未加入。 */
export function resolveSharePool(poolId: string | null | undefined, pools: SharePoolRef[]) {
  const pool = poolId ? pools.find((item) => item.id === poolId) : undefined;
  return { poolId: pool?.id ?? null, poolName: pool?.name ?? null };
}

/** 两辆车都在同一个非空共享池时，才允许互相借车。 */
export function sameSharePool(
  left: { poolId?: string | null } | null | undefined,
  right: { poolId?: string | null } | null | undefined,
) {
  return Boolean(left?.poolId) && left?.poolId === right?.poolId;
}
