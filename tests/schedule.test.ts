import { describe, expect, test } from "bun:test";

import {
  addInterval,
  compareChores,
  isDue,
  isPausedOn,
  maskToWeekdays,
  weekdaysToMask,
} from "../src/schedule";

describe("chore schedules", () => {
  test("converts ISO weekdays to and from a Monday-first bitmask", () => {
    expect(weekdaysToMask([2, 4, 7])).toBe(74);
    expect(maskToWeekdays(74)).toEqual([2, 4, 7]);
  });

  test("daily chores are due every day", () => {
    expect(isDue({ kind: "daily" }, "2026-09-27")).toBe(true);
    expect(isDue({ kind: "daily" }, "2026-09-28")).toBe(true);
  });

  test("weekdays use ISO day 7 for Sunday and day 1 for Monday", () => {
    expect(isDue({ kind: "weekdays", weekdays: [7] }, "2026-09-27")).toBe(true);
    expect(isDue({ kind: "weekdays", weekdays: [1] }, "2026-09-27")).toBe(false);
    expect(isDue({ kind: "weekdays", weekdays: [1] }, "2026-09-28")).toBe(true);
  });

  test("every N days counts whole calendar days from the anchor", () => {
    const everyThree = { kind: "everyN" as const, n: 3, unit: "day" as const, anchorDate: "2026-09-27", fromLastDone: false };
    expect(isDue(everyThree, "2026-09-27")).toBe(true);
    expect(isDue(everyThree, "2026-09-28")).toBe(false);
    expect(isDue(everyThree, "2026-09-30")).toBe(true);
    expect(isDue(everyThree, "2026-09-26")).toBe(false);
    expect(isDue({ ...everyThree, n: 1 }, "2026-09-28")).toBe(true);
  });

  test("every 2 weeks falls on the anchor's weekday every other week", () => {
    const schedule = { kind: "everyN" as const, n: 2, unit: "week" as const, anchorDate: "2026-10-19", fromLastDone: false };
    expect(isDue(schedule, "2026-10-19")).toBe(true);
    expect(isDue(schedule, "2026-10-20")).toBe(false);
    expect(isDue(schedule, "2026-10-26")).toBe(false);
    expect(isDue(schedule, "2026-11-02")).toBe(true);
    expect(isDue(schedule, "2026-10-05")).toBe(false);
  });

  test("every 3 months from the 31st falls on the last day of shorter months", () => {
    const schedule = { kind: "everyN" as const, n: 3, unit: "month" as const, anchorDate: "2026-01-31", fromLastDone: false };
    expect(isDue(schedule, "2026-01-31")).toBe(true);
    expect(isDue(schedule, "2026-02-28")).toBe(false);
    expect(isDue(schedule, "2026-04-30")).toBe(true);
    expect(isDue(schedule, "2026-05-01")).toBe(false);
    expect(isDue(schedule, "2026-07-31")).toBe(true);
    expect(isDue(schedule, "2026-07-30")).toBe(false);
    expect(isDue(schedule, "2025-10-31")).toBe(false);
  });

  test("counting from last done is due only on its anchor day", () => {
    const schedule = { kind: "everyN" as const, n: 2, unit: "week" as const, anchorDate: "2026-10-19", fromLastDone: true };
    expect(isDue(schedule, "2026-10-19")).toBe(true);
    expect(isDue(schedule, "2026-10-20")).toBe(false);
    expect(isDue(schedule, "2026-11-02")).toBe(false);
  });

  test("monthly day 31 falls on the last day of short months", () => {
    const schedule = { kind: "monthly" as const, monthDays: [31] };
    expect(isDue(schedule, "2026-09-30")).toBe(true);
    expect(isDue(schedule, "2026-09-29")).toBe(false);
    expect(isDue(schedule, "2026-10-31")).toBe(true);
    expect(isDue(schedule, "2026-10-30")).toBe(false);
    expect(isDue(schedule, "2027-02-28")).toBe(true);
    expect(isDue(schedule, "2028-02-29")).toBe(true);
    expect(isDue(schedule, "2028-02-28")).toBe(false);
  });

  test("monthly day 29 follows leap years", () => {
    const schedule = { kind: "monthly" as const, monthDays: [29] };
    expect(isDue(schedule, "2027-02-28")).toBe(true);
    expect(isDue(schedule, "2028-02-28")).toBe(false);
    expect(isDue(schedule, "2028-02-29")).toBe(true);
  });

  test("monthly on several days is due on each of them", () => {
    const schedule = { kind: "monthly" as const, monthDays: [1, 15] };
    expect(isDue(schedule, "2026-10-01")).toBe(true);
    expect(isDue(schedule, "2026-10-15")).toBe(true);
    expect(isDue(schedule, "2026-10-14")).toBe(false);
  });

  test("the 30th and 31st in February make one turn on the 28th", () => {
    const schedule = { kind: "monthly" as const, monthDays: [30, 31] };
    expect(isDue(schedule, "2027-02-27")).toBe(false);
    expect(isDue(schedule, "2027-02-28")).toBe(true);
    expect(isDue(schedule, "2027-03-30")).toBe(true);
    expect(isDue(schedule, "2027-03-31")).toBe(true);
  });

  test("addInterval adds days, weeks and months, clamping to the month's last day", () => {
    expect(addInterval("2026-10-19", 3, "day")).toBe("2026-10-22");
    expect(addInterval("2026-12-30", 1, "week")).toBe("2027-01-06");
    expect(addInterval("2026-03-15", 12, "month")).toBe("2027-03-15");
    expect(addInterval("2026-01-31", 1, "month")).toBe("2026-02-28");
    expect(addInterval("2028-01-31", 1, "month")).toBe("2028-02-29");
    expect(addInterval("2026-11-30", 3, "month")).toBe("2027-02-28");
  });

  test("a paused chore returns on its until date", () => {
    expect(isPausedOn(true, null, "2026-10-04")).toBe(true);
    expect(isPausedOn(true, "2026-10-05", "2026-10-04")).toBe(true);
    expect(isPausedOn(true, "2026-10-05", "2026-10-05")).toBe(false);
    expect(isPausedOn(false, null, "2026-10-04")).toBe(false);
  });

  test("Today order puts running chores first, then time, Vietnamese name, and id", () => {
    const chore = (id: number, name: string, time: string, paused: boolean) => ({
      id,
      name,
      emoji: "🌿",
      note: null,
      schedule: { kind: "daily" as const },
      pause: paused ? { until: null } : null,
      dueToday: true,
      slots: [{ id, time, mark: null }],
    });
    const chores = [
      chore(1, "A", "06:00", true),
      chore(2, "B", "18:00", false),
      chore(3, "Tưới", "07:00", false),
      chore(4, "Đổ", "07:00", false),
      chore(9, "Đổ", "07:00", false),
    ];

    expect(chores.sort(compareChores).map(({ id }) => id)).toEqual([4, 9, 3, 2, 1]);
  });

  test("Today order compares Vietnamese names numerically at the same time", () => {
    const chore = (id: number, name: string) => ({
      id,
      name,
      emoji: "🌿",
      note: null,
      schedule: { kind: "daily" as const },
      pause: null,
      dueToday: true,
      slots: [{ id, time: "07:00", mark: null }],
    });

    expect([chore(1, "Việc 10"), chore(2, "Việc 2")].sort(compareChores).map(({ name }) => name))
      .toEqual(["Việc 2", "Việc 10"]);
  });

  test("Today order puts all-day chores before timed ones", () => {
    const chore = (id: number, time: string | null) => ({
      id, name: "Việc", emoji: "🌿", note: null, schedule: { kind: "daily" as const }, pause: null, dueToday: true,
      slots: [{ id, time, mark: null }],
    });
    expect([chore(1, "00:00"), chore(2, null)].sort(compareChores).map(({ id }) => id)).toEqual([2, 1]);
  });
});
