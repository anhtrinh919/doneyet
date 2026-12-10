import { afterEach, describe, expect, test } from "bun:test";

import {
  addDays,
  isValidDate,
  knownTimeZone,
  localDate,
  minutesOfDay,
  msUntilWallClock,
  now,
  serverTimeZone,
  setNowOverride,
} from "../src/time";

const HCM = "Asia/Ho_Chi_Minh";
const NEW_YORK = "America/New_York";

describe("family time", () => {
  afterEach(() => setNowOverride(null));

  test("changes date at midnight in Ho Chi Minh City (UTC+7)", () => {
    expect(localDate(Date.UTC(2026, 8, 26, 16, 59, 59), HCM)).toBe("2026-09-26");
    expect(localDate(Date.UTC(2026, 8, 26, 17, 0, 0), HCM)).toBe("2026-09-27");
  });

  test("returns minutes since midnight in Ho Chi Minh City", () => {
    expect(minutesOfDay(Date.UTC(2026, 8, 27, 0, 12), HCM)).toBe(432);
    expect(minutesOfDay(Date.UTC(2026, 8, 26, 17, 0), HCM)).toBe(0);
    expect(minutesOfDay(Date.UTC(2026, 8, 26, 16, 59), HCM)).toBe(1439);
  });

  test("changes date at New York midnight, in summer (UTC-4) and winter (UTC-5)", () => {
    expect(localDate(Date.UTC(2026, 8, 27, 3, 59), NEW_YORK)).toBe("2026-09-26");
    expect(localDate(Date.UTC(2026, 8, 27, 4, 0), NEW_YORK)).toBe("2026-09-27");
    expect(localDate(Date.UTC(2026, 11, 10, 4, 59), NEW_YORK)).toBe("2026-12-09");
    expect(localDate(Date.UTC(2026, 11, 10, 5, 0), NEW_YORK)).toBe("2026-12-10");
  });

  test("19:00 in New York is 23:00 UTC in summer and 00:00 UTC in winter", () => {
    expect(minutesOfDay(Date.UTC(2026, 8, 27, 23, 0), NEW_YORK)).toBe(19 * 60);
    expect(minutesOfDay(Date.UTC(2026, 11, 10, 0, 0), NEW_YORK)).toBe(19 * 60);
  });

  test("the spring-forward night skips from 01:59 to 03:00 in New York", () => {
    expect(minutesOfDay(Date.UTC(2026, 2, 8, 6, 59), NEW_YORK)).toBe(1 * 60 + 59);
    expect(minutesOfDay(Date.UTC(2026, 2, 8, 7, 0), NEW_YORK)).toBe(3 * 60);
  });

  test("counts the wait to the next wall-clock midnight, across daylight saving", () => {
    const HOUR = 60 * 60 * 1000;
    // 23:00 in Ho Chi Minh City.
    expect(msUntilWallClock(Date.UTC(2026, 8, 26, 16, 0), 0, HCM)).toBe(HOUR);
    // Exactly midnight waits a whole day.
    expect(msUntilWallClock(Date.UTC(2026, 8, 26, 17, 0), 0, HCM)).toBe(24 * HOUR);
    // 00:30 EST on 8 March: the clocks skip an hour, so the next midnight (04:00 UTC on the 9th) is 22.5 hours away.
    expect(msUntilWallClock(Date.UTC(2026, 2, 8, 5, 30), 0, NEW_YORK)).toBe(22.5 * HOUR);
    // 00:30 EDT on 1 November: the clocks repeat an hour, so the next midnight (05:00 UTC on the 2nd) is 24.5 hours away.
    expect(msUntilWallClock(Date.UTC(2026, 10, 1, 4, 30), 0, NEW_YORK)).toBe(24.5 * HOUR);
  });

  test("knows a real zone by its proper name and refuses anything else", () => {
    expect(knownTimeZone(NEW_YORK)).toBe(NEW_YORK);
    expect(knownTimeZone("america/new_york")).toBe(NEW_YORK);
    expect(knownTimeZone("Mars/Olympus")).toBeNull();
    expect(knownTimeZone("")).toBeNull();
    expect(knownTimeZone(42)).toBeNull();
    expect(knownTimeZone(undefined)).toBeNull();
  });

  test("the server zone follows TZ", () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "Europe/Berlin";
      expect(serverTimeZone()).toBe("Europe/Berlin");
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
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

  test("uses and resets the clock override", () => {
    setNowOverride(1_797_110_400_000);
    expect(now()).toBe(1_797_110_400_000);

    setNowOverride(null);
    expect(Math.abs(now() - Date.now())).toBeLessThan(100);
  });
});

describe("a zone this device does not know", () => {
  // An older phone may lack a newer zone name another member's phone sent; it falls back to its own clock.
  test("reads the device's own clock instead of throwing", () => {
    const ms = Date.parse("2026-07-01T20:30:00Z"); // 03:30 on 2 July in Ho Chi Minh, the test device's zone
    expect(localDate(ms, "Not/AZone")).toBe("2026-07-02");
    expect(minutesOfDay(ms, "Not/AZone")).toBe(3 * 60 + 30);
  });
});
