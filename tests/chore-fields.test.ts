import { describe, expect, test } from "bun:test";

import {
  checkChoreEmoji,
  checkChoreFields,
  planSlots,
} from "../src/chore-fields";

const today = "2026-09-27";

describe("chore field checks", () => {
  test("accepts exactly one emoji, including its optional variation selector", () => {
    expect(checkChoreEmoji("🐕")).toBe("🐕");
    expect(checkChoreEmoji("🗑️")).toBe("🗑️");
    expect(checkChoreEmoji("👨‍👩‍👧")).toBe("👨‍👩‍👧");
    expect(checkChoreEmoji("🇻🇳")).toBe("🇻🇳");
    expect(checkChoreEmoji("🗑")).toBe("🗑️");
    expect(checkChoreEmoji("a")).toBeNull();
    expect(checkChoreEmoji("🐕🐕")).toBeNull();
    expect(checkChoreEmoji("")).toBeNull();
  });

  test("cleans names and counts their Unicode code points", () => {
    const base = { emoji: "🐕", note: null, schedule: { kind: "daily" }, slots: [{ time: "07:00" }] };
    expect(checkChoreFields({ ...base, name: "a".repeat(40) }, { partial: false, today }).ok).toBe(true);
    expect(checkChoreFields({ ...base, name: "  Feed   the dog  " }, { partial: false, today }))
      .toEqual({ ok: true, value: { ...base, name: "Feed the dog" } });
    expect(checkChoreFields({ ...base, name: "a".repeat(41) }, { partial: false, today }))
      .toEqual({ ok: false, code: "CHORE_NAME_TOO_LONG", field: "name" });
  });

  test("normalizes empty notes and limits note length", () => {
    const base = { name: "Feed the dog", emoji: "🐕", schedule: { kind: "daily" }, slots: [{ time: "07:00" }] };
    const accepted = checkChoreFields({ ...base, note: "a".repeat(120) }, { partial: false, today });
    expect(accepted).toEqual({ ok: true, value: { ...base, note: "a".repeat(120) } });
    expect(checkChoreFields({ ...base, note: "a".repeat(121) }, { partial: false, today }))
      .toEqual({ ok: false, code: "NOTE_TOO_LONG", field: "note" });
    expect(checkChoreFields({ ...base, note: "   " }, { partial: false, today }))
      .toEqual({ ok: true, value: { ...base, note: null } });
    expect(checkChoreFields({ ...base, note: "  Half a cup  " }, { partial: false, today }))
      .toEqual({ ok: true, value: { ...base, note: "Half a cup" } });
    expect(checkChoreFields({ note: " x " }, { partial: true, today }))
      .toEqual({ ok: true, value: { note: "x" } });
    expect(checkChoreFields(base, { partial: false, today }))
      .toEqual({ ok: true, value: { ...base, note: null } });
    expect(checkChoreFields({}, { partial: true, today })).toEqual({ ok: true, value: {} });
  });

  test("accepts an optional boolean private flag on full and partial checks", () => {
    const base = { name: "Feed the dog", emoji: "🐕", note: null, schedule: { kind: "daily" }, slots: [{ time: "07:00" }] };
    expect(checkChoreFields({ ...base, private: true }, { partial: false, today }))
      .toEqual({ ok: true, value: { ...base, private: true } });
    expect(checkChoreFields({ private: false }, { partial: true, today }))
      .toEqual({ ok: true, value: { private: false } });
    for (const bad of [1, "true", null]) {
      expect(checkChoreFields({ private: bad }, { partial: true, today }))
        .toEqual({ ok: false, code: "PRIVATE_INVALID", field: "private" });
    }
  });

  test("returns the first invalid field in the documented order", () => {
    expect(checkChoreFields(
      { name: "", schedule: { kind: "weekdays", weekdays: [] }, slots: [] },
      { partial: false, today },
    )).toEqual({ ok: false, code: "CHORE_NAME_EMPTY", field: "name" });
  });

  test("validates and sorts weekday schedules", () => {
    expect(checkChoreFields({}, { partial: true, today })).toEqual({ ok: true, value: {} });
    expect(checkChoreFields({ schedule: { kind: "yearly" } }, { partial: true, today }))
      .toEqual({ ok: false, code: "SCHEDULE_INVALID", field: "schedule" });
    expect(checkChoreFields({ schedule: { kind: "weekdays", weekdays: [] } }, { partial: true, today }))
      .toEqual({ ok: false, code: "NO_WEEKDAY", field: "schedule.weekdays" });
    expect(checkChoreFields({ schedule: { kind: "weekdays", weekdays: [8] } }, { partial: true, today }))
      .toEqual({ ok: false, code: "WEEKDAY_INVALID", field: "schedule.weekdays" });
    expect(checkChoreFields({ schedule: { kind: "weekdays", weekdays: [1, 1] } }, { partial: true, today }))
      .toEqual({ ok: false, code: "WEEKDAY_INVALID", field: "schedule.weekdays" });
    expect(checkChoreFields({ schedule: { kind: "weekdays", weekdays: [7, 1, 4] } }, { partial: true, today }))
      .toEqual({ ok: true, value: { schedule: { kind: "weekdays", weekdays: [1, 4, 7] } } });
  });

  test("validates every-N schedules: count, unit and the last-done switch", () => {
    const check = (schedule: unknown) => checkChoreFields({ schedule }, { partial: true, today });
    expect(check({ kind: "everyN", n: 0, unit: "day" }))
      .toEqual({ ok: false, code: "EVERY_N_INVALID", field: "schedule.n" });
    expect(check({ kind: "everyN", n: 2 }))
      .toEqual({ ok: false, code: "UNIT_INVALID", field: "schedule.unit" });
    expect(check({ kind: "everyN", n: 2, unit: "year" }))
      .toEqual({ ok: false, code: "UNIT_INVALID", field: "schedule.unit" });
    expect(check({ kind: "everyN", n: 2, unit: "week", fromLastDone: "yes" }))
      .toEqual({ ok: false, code: "FROM_LAST_DONE_INVALID", field: "schedule.fromLastDone" });
    expect(check({ kind: "everyN", n: 2, unit: "week" }))
      .toEqual({ ok: true, value: { schedule: { kind: "everyN", n: 2, unit: "week", fromLastDone: false } } });
    expect(check({ kind: "everyN", n: 3, unit: "month", fromLastDone: true }))
      .toEqual({ ok: true, value: { schedule: { kind: "everyN", n: 3, unit: "month", fromLastDone: true } } });
  });

  test("validates and sorts monthly days", () => {
    const check = (schedule: unknown) => checkChoreFields({ schedule }, { partial: true, today });
    expect(check({ kind: "monthly", monthDays: [] }))
      .toEqual({ ok: false, code: "NO_MONTH_DAY", field: "schedule.monthDays" });
    for (const bad of [undefined, 15, [0], [32], [1.5], [15, 15], ["15"]]) {
      expect(check({ kind: "monthly", monthDays: bad }))
        .toEqual({ ok: false, code: "MONTH_DAY_INVALID", field: "schedule.monthDays" });
    }
    expect(check({ kind: "monthly", monthDays: [15, 1, 31] }))
      .toEqual({ ok: true, value: { schedule: { kind: "monthly", monthDays: [1, 15, 31] } } });
  });

  test("no times means all day, except for a chore due every day", () => {
    const base = { name: "Tưới cây", emoji: "🪴", note: null, slots: [] };
    expect(checkChoreFields({ ...base, schedule: { kind: "weekdays", weekdays: [6] } }, { partial: false, today }))
      .toEqual({ ok: true, value: { ...base, schedule: { kind: "weekdays", weekdays: [6] } } });
    expect(checkChoreFields({ ...base, schedule: { kind: "daily" } }, { partial: false, today }))
      .toEqual({ ok: false, code: "NO_TIME", field: "slots" });
    expect(checkChoreFields({ ...base, schedule: { kind: "everyN", n: 1, unit: "day" } }, { partial: false, today }))
      .toEqual({ ok: false, code: "NO_TIME", field: "slots" });
    const allMonth = Array.from({ length: 31 }, (_, i) => i + 1);
    expect(checkChoreFields({ ...base, schedule: { kind: "monthly", monthDays: allMonth } }, { partial: false, today }))
      .toEqual({ ok: false, code: "NO_TIME", field: "slots" });
    expect(checkChoreFields({ slots: [] }, { partial: true, today })).toEqual({ ok: true, value: { slots: [] } });
    expect(checkChoreFields({ slots: "none" }, { partial: true, today }))
      .toEqual({ ok: false, code: "NO_TIME", field: "slots" });
  });

  test("validates slot times and duplicate times", () => {
    expect(checkChoreFields({ slots: [{ time: "24:00" }] }, { partial: true, today }))
      .toEqual({ ok: false, code: "TIME_INVALID", field: "slots" });
    expect(checkChoreFields({ slots: [{ time: "7:5" }] }, { partial: true, today }))
      .toEqual({ ok: false, code: "TIME_INVALID", field: "slots" });
    expect(checkChoreFields({ slots: [{ time: "07:00" }, { time: "07:00" }] }, { partial: true, today }))
      .toEqual({ ok: false, code: "TIME_DUPLICATE", field: "slots" });
  });

  test("allows pause dates only when paused and later than today", () => {
    expect(checkChoreFields({ paused: true, pausedUntil: "2026-09-27" }, { partial: true, today }))
      .toEqual({ ok: false, code: "PAUSE_DATE_INVALID", field: "pausedUntil" });
    expect(checkChoreFields({ paused: true, pausedUntil: "2026-09-28" }, { partial: true, today }))
      .toEqual({ ok: true, value: { pause: { paused: true, pausedUntil: "2026-09-28" } } });
    expect(checkChoreFields({ paused: false, pausedUntil: "2026-10-01" }, { partial: true, today }))
      .toEqual({ ok: false, code: "PAUSE_DATE_INVALID", field: "pausedUntil" });
    expect(checkChoreFields({ paused: true, pausedUntil: "2026-02-29" }, { partial: true, today }))
      .toEqual({ ok: false, code: "PAUSE_DATE_INVALID", field: "pausedUntil" });
    expect(checkChoreFields({ paused: false }, { partial: true, today }))
      .toEqual({ ok: true, value: { pause: { paused: false, pausedUntil: null } } });
    expect(checkChoreFields({ paused: false, pausedUntil: null }, { partial: true, today }))
      .toEqual({ ok: false, code: "PAUSE_DATE_INVALID", field: "pausedUntil" });
  });
});

describe("slot matching", () => {
  test("updates live ids, revives the most recently removed matching slot, adds and removes", () => {
    expect(planSlots(
      [{ id: 1, time: "07:00" }, { id: 2, time: "19:00" }],
      [{ id: 3, time: "12:00", removedAt: 200 }, { id: 5, time: "12:00", removedAt: 100 }],
      [{ id: 1, time: "07:30" }, { time: "12:00" }, { time: "21:00" }],
    )).toEqual({
      update: [{ id: 1, time: "07:30" }],
      revive: [3],
      add: ["21:00"],
      remove: [2],
    });
  });

  test("breaks a removedAt tie by the highest id", () => {
    expect(planSlots(
      [],
      [{ id: 3, time: "12:00", removedAt: 100 }, { id: 5, time: "12:00", removedAt: 100 }],
      [{ time: "12:00" }],
    )).toEqual({ update: [], revive: [5], add: [], remove: [] });
  });

  test("keeps a live slot when its time is removed and re-added in one save", () => {
    expect(planSlots(
      [{ id: 1, time: "07:00" }, { id: 2, time: "19:00" }],
      [],
      [{ time: "07:00" }, { id: 2, time: "19:00" }],
    )).toEqual({
      update: [{ id: 2, time: "19:00" }],
      revive: [],
      add: [],
      remove: [],
    });
  });

  test("lets an id entry win over a no-id entry with the same time", () => {
    expect(planSlots(
      [{ id: 1, time: "07:00" }, { id: 2, time: "19:00" }],
      [],
      [{ id: 2, time: "07:00" }, { time: "07:00" }],
    )).toEqual({
      update: [{ id: 2, time: "07:00" }],
      revive: [],
      add: [],
      remove: [1],
    });
  });

  test("rejects the same slot id twice", () => {
    expect(planSlots(
      [{ id: 1, time: "07:00" }, { id: 2, time: "19:00" }],
      [],
      [{ id: 1, time: "07:00" }, { id: 1, time: "08:00" }],
    )).toBe("SLOT_NOT_FOUND");
  });

  test("rejects a no-longer-live slot id", () => {
    expect(planSlots(
      [{ id: 1, time: "07:00" }, { id: 2, time: "19:00" }],
      [],
      [{ id: 9, time: "08:00" }],
    )).toBe("SLOT_NOT_FOUND");
  });
});
