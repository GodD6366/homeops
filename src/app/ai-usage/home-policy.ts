/**
 * 原车保存在每把 Key 的策略里（homeGroupId + homeAccountId）。
 * 这里只决定保存后的回车基准、状态和给用户看的说明。
 */

export interface HomeUpdatePlan {
  /** 不在原车上时记录的周窗口终点；已在原车上则为 null。 */
  homeResetAt: number | null;
  state: 'watching' | 'waiting' | 'idle' | 'returning' | 'locked';
  message: string;
}

export function planHomeUpdate(input: {
  enabled: boolean;
  /** 这次是否改了原车分组。 */
  homeChanged: boolean;
  /** 第一次把推断的原车写进策略。 */
  firstSave: boolean;
  /** Key 现在就在新原车上。 */
  onHome: boolean;
  /** 当前车和新原车在同一个共享池。 */
  samePool: boolean;
  homeName: string;
  waitingReason: string | null;
  /** 旧的回车基准；只有原车分组没变时才沿用。 */
  previousResetAt: number | null;
  /** 新原车当前这周的重置时间；缺失或已过期则为 null。 */
  nextResetAt: number | null;
}): HomeUpdatePlan {
  const homeResetAt = input.onHome ? null : !input.homeChanged && input.previousResetAt !== null ? input.previousResetAt : input.nextResetAt;
  const state = !input.onHome && !input.samePool ? 'locked'
    : !input.enabled && !input.onHome ? 'returning'
      : input.enabled && input.waitingReason ? 'waiting'
        : input.enabled ? 'watching'
          : 'idle';
  const auto = !input.enabled
    ? '自动借车已关闭'
    : input.waitingReason
      ? `自动借车已开启；${input.waitingReason}`
      : '自动借车已开启，每分钟检查 7 天额度';
  if (!input.homeChanged && !input.firstSave) return { homeResetAt, state, message: auto };
  if (!input.homeChanged) return { homeResetAt, state, message: `原车已确认为「${input.homeName}」。${auto}` };
  if (input.onHome) return { homeResetAt, state, message: `原车已保存为「${input.homeName}」，Key 就在这辆车上。${auto}` };
  if (!input.samePool) {
    return {
      homeResetAt,
      state,
      message: `原车已改为「${input.homeName}」。当前车不在同一共享池，后台会尽快归回。${input.enabled ? '归回后继续按这辆原车自动借车。' : '自动借车已关闭。'}`,
    };
  }
  return {
    homeResetAt,
    state,
    message: `原车已改为「${input.homeName}」。Key 仍留在当前车，这辆原车周额度重置后自动回去。${input.enabled ? auto : '自动借车已关闭，回车检查仍会继续。'}`,
  };
}

/** 保存前的说明：跟着下拉框里选中的车变化。 */
export function homeChangeHint(input: {
  saved: boolean;
  dirty: boolean;
  homeName: string;
  onHome: boolean;
  samePool: boolean;
  homeInPool: boolean;
}): string {
  if (!input.dirty && !input.saved) return `尚未保存。现在暂按「${input.homeName}」显示，确认后才作为回车目标。`;
  if (!input.dirty && !input.onHome && !input.samePool) return `已保存为「${input.homeName}」。Key 不在这辆车上，而且不在同一共享池，后台会尽快归回。`;
  if (!input.dirty && !input.onHome) return `已保存为「${input.homeName}」。Key 还在别的车上，原车周额度重置后自动回去。`;
  if (!input.dirty && !input.homeInPool) return `已保存为「${input.homeName}」。这辆车未加入共享池，只会使用自己的额度。`;
  if (!input.dirty) return `已保存为「${input.homeName}」。额度不足时只向同池的车借，重置后回到这辆车。`;
  if (input.onHome) return `保存后，原车改为当前所在的「${input.homeName}」，不再等待回原来的车。`;
  if (!input.homeInPool) return `「${input.homeName}」未加入共享池。保存后自动借车关闭；如果 Key 不在这辆车上，会尽快归回。`;
  if (!input.samePool) return `「${input.homeName}」和当前车不在同一共享池。保存后会尽快归回，不再跨池停留。`;
  return `保存后 Key 先留在当前车，等「${input.homeName}」的周额度重置再自动回去。`;
}
