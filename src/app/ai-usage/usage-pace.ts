const DAYS_IN_SEVEN_DAY_WINDOW = 7;
const SECONDS_PER_DAY = 24 * 60 * 60;

export interface SevenDayUsagePace {
  usedDailyAverage: number;
  remainingDailyAverage: number;
  isRemainingDailyLow: boolean;
}

export interface SevenDayRemainingGauge {
  remainingPercent: number;
  isLow: boolean;
}

/**
 * 把 7 天额度窗口换算成已过时段与剩余时段的日均额度占比。
 */
export function calculateSevenDayUsagePace(
  utilization: number,
  remainingSeconds: number,
): SevenDayUsagePace | null {
  if (!Number.isFinite(utilization) || !Number.isFinite(remainingSeconds))
    return null;

  const remainingDays = Math.min(
    DAYS_IN_SEVEN_DAY_WINDOW,
    Math.max(0, remainingSeconds / SECONDS_PER_DAY),
  );
  const elapsedDays = DAYS_IN_SEVEN_DAY_WINDOW - remainingDays;
  if (elapsedDays <= 0 || remainingDays <= 0) return null;

  const usedPercent = Math.min(100, Math.max(0, utilization));
  const usedDailyAverage = usedPercent / elapsedDays;
  const remainingDailyAverage = (100 - usedPercent) / remainingDays;

  return {
    usedDailyAverage,
    remainingDailyAverage,
    isRemainingDailyLow: remainingDailyAverage < 10,
  };
}

/**
 * 把已用比例转换为油表式剩余额度，并标记低余量状态。
 */
export function calculateSevenDayRemainingGauge(
  utilization: number,
): SevenDayRemainingGauge | null {
  if (!Number.isFinite(utilization)) return null;

  const usedPercent = Math.min(100, Math.max(0, utilization));
  const remainingPercent = 100 - usedPercent;

  return {
    remainingPercent,
    isLow: remainingPercent <= 20,
  };
}
