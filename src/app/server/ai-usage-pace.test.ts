import assert from "node:assert/strict";
import test from "node:test";

import {
  calculateSevenDayRemainingGauge,
  calculateSevenDayUsagePace,
} from "@/app/ai-usage/usage-pace";

const DAY_IN_SECONDS = 24 * 60 * 60;

test("7D usage pace averages used and remaining quota by their own days", () => {
  const pace = calculateSevenDayUsagePace(20, 3.5 * DAY_IN_SECONDS);

  assert.ok(pace);
  assert.equal(pace.usedDailyAverage, 20 / 3.5);
  assert.equal(pace.remainingDailyAverage, 80 / 3.5);
  assert.equal(pace.isRemainingDailyLow, false);
});

test("7D remaining daily average turns low only below 10 percent", () => {
  const atThreshold = calculateSevenDayUsagePace(65, 3.5 * DAY_IN_SECONDS);
  const belowThreshold = calculateSevenDayUsagePace(65.1, 3.5 * DAY_IN_SECONDS);

  assert.ok(atThreshold);
  assert.ok(belowThreshold);
  assert.equal(atThreshold.remainingDailyAverage, 10);
  assert.equal(atThreshold.isRemainingDailyLow, false);
  assert.equal(belowThreshold.isRemainingDailyLow, true);
});

test("7D gauge displays remaining quota instead of used quota", () => {
  const gauge = calculateSevenDayRemainingGauge(52);
  const highRemainingGauge = calculateSevenDayRemainingGauge(5);

  assert.ok(gauge);
  assert.ok(highRemainingGauge);
  assert.equal(gauge.remainingPercent, 48);
  assert.equal(gauge.isLow, false);
  assert.equal(highRemainingGauge.remainingPercent, 95);
  assert.equal(highRemainingGauge.isLow, false);
});

test("7D gauge marks 20 percent or less as low quota", () => {
  const aboveThreshold = calculateSevenDayRemainingGauge(79.9);
  const atThreshold = calculateSevenDayRemainingGauge(80);

  assert.ok(aboveThreshold);
  assert.ok(atThreshold);
  assert.equal(aboveThreshold.isLow, false);
  assert.equal(atThreshold.isLow, true);
});

test("7D usage pace is unavailable before the window starts or after it resets", () => {
  assert.equal(calculateSevenDayUsagePace(0, 7 * DAY_IN_SECONDS), null);
  assert.equal(calculateSevenDayUsagePace(100, 0), null);
  assert.equal(calculateSevenDayRemainingGauge(Number.NaN), null);
});
