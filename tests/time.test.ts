import { afterEach, describe, expect, test } from "bun:test";

import {
  addDays,
  isValidDate,
  now,
  setNowOverride,
  slotMs,
  vnDate,
  vnMinutesOfDay,
} from "../src/time";

describe("Vietnam time", () => {
  afterEach(() => setNowOverride(null));

  test("changes date at midnight in UTC+7", () => {
    expect(vnDate(Date.UTC(2026, 8, 26, 16, 59, 59))).toBe("2026-09-26");
    expect(vnDate(Date.UTC(2026, 8, 26, 17, 0, 0))).toBe("2026-09-27");
  });

  test("returns minutes since midnight in Vietnam", () => {
    expect(vnMinutesOfDay(Date.UTC(2026, 8, 27, 0, 12))).toBe(432);
    expect(vnMinutesOfDay(Date.UTC(2026, 8, 26, 17, 0))).toBe(0);
    expect(vnMinutesOfDay(Date.UTC(2026, 8, 26, 16, 59))).toBe(1439);
  });

  test("recognizes only real ISO calendar dates", () => {
    expect(isValidDate("2026-13-99")).toBe(false);
    expect(isValidDate("2026-02-29")).toBe(false);
    expect(isValidDate("2028-02-29")).toBe(true);
    expect(isValidDate("2026-2-01")).toBe(false);
  });

  test("adds positive and negative calendar days across month and year ends", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
  });

  test("converts a Vietnam slot time to UTC milliseconds", () => {
    expect(slotMs("2026-01-01", "00:00")).toBe(Date.UTC(2025, 11, 31, 17, 0));
  });

  test("uses and resets the clock override", () => {
    setNowOverride(1_797_110_400_000);
    expect(now()).toBe(1_797_110_400_000);

    setNowOverride(null);
    expect(Math.abs(now() - Date.now())).toBeLessThan(100);
  });
});
