import { expect, test } from "bun:test";

import {
  countsFromToday,
  editorBody,
  editorErrors,
  nextFreeTime,
  privateChoice,
  type EditorForm,
} from "../web/screens/ChoreEditor";

function form(overrides: Partial<EditorForm> = {}): EditorForm {
  return {
    name: "Water plants",
    emoji: "🪴",
    ownEmoji: "",
    note: "",
    kind: "daily",
    weekdays: [],
    n: 1,
    unit: "day",
    fromLastDone: false,
    monthDays: [1],
    slots: [{ time: "07:00" }],
    ...overrides,
  };
}

test("editorErrors reports all local field failures", () => {
  expect(editorErrors(form({ name: "  ", kind: "weekdays", weekdays: [], slots: [{ time: "07:00" }, { time: "07:00" }] }))).toEqual({
    name: "error.choreNameEmpty",
    weekdays: "error.noWeekday",
    slots: "error.timeDuplicate",
  });
});

test("no time is all day, except for a chore due every day", () => {
  expect(editorErrors(form({ kind: "weekdays", weekdays: [7], slots: [] }))).toEqual({});
  expect(editorErrors(form({ kind: "everyN", n: 1, unit: "week", slots: [] }))).toEqual({});
  expect(editorErrors(form({ kind: "everyN", n: 1, fromLastDone: true, slots: [] }))).toEqual({});
  for (const everyDay of [{ kind: "daily" as const }, { kind: "weekdays" as const, weekdays: [1, 2, 3, 4, 5, 6, 7] }, { kind: "everyN" as const, n: 1 }]) {
    expect(editorErrors(form({ ...everyDay, slots: [] }))).toEqual({ slots: "error.noTime" });
  }
});

test("editorErrors asks for at least one month day", () => {
  expect(editorErrors(form({ kind: "monthly", monthDays: [] }))).toEqual({ monthDays: "error.noMonthDay" });
});

test("editorBody sends every-N units and sorted month days", () => {
  expect(editorBody(form({ kind: "everyN", n: 2, unit: "week" })).schedule)
    .toEqual({ kind: "everyN", n: 2, unit: "week", fromLastDone: false });
  expect(editorBody(form({ kind: "everyN", n: 2, unit: "week", fromLastDone: true })).schedule)
    .toEqual({ kind: "everyN", n: 2, unit: "week", fromLastDone: true });
  expect(editorBody(form({ kind: "monthly", monthDays: [15, 1] })).schedule)
    .toEqual({ kind: "monthly", monthDays: [1, 15] });
});

test("editorErrors rejects duplicate times", () => {
  expect(editorErrors(form({ slots: [{ time: "07:00" }, { time: "07:00" }] }))).toEqual({
    slots: "error.timeDuplicate",
  });
});

test("nextFreeTime starts at 07:00 and skips occupied whole hours", () => {
  expect(nextFreeTime([])).toBe("07:00");
  expect(nextFreeTime([{ time: "07:00" }])).toBe("08:00");
  expect(nextFreeTime([{ time: "07:00" }, { time: "08:00" }])).toBe("09:00");
  expect(nextFreeTime(Array.from({ length: 24 }, (_, hour) => ({
    time: `${String(hour).padStart(2, "0")}:00`,
  })).filter((slot) => slot.time !== "06:00"))).toBe("06:00");
});

test("editorBody cleans fields and preserves only known slot ids", () => {
  expect(editorBody(form({
    kind: "weekdays",
    weekdays: [7, 2],
    ownEmoji: " 🧃 ",
    note: "  ",
    slots: [{ id: 4, time: "07:00" }, { time: "19:00" }],
  }))).toEqual({
    name: "Water plants",
    emoji: "🧃",
    note: null,
    schedule: { kind: "weekdays", weekdays: [2, 7] },
    slots: [{ id: 4, time: "07:00" }, { time: "19:00" }],
  });
});

test("countsFromToday only appears when an every-N schedule starts again", () => {
  expect(countsFromToday(form({ kind: "everyN", n: 3 }), null)).toBe(true);

  const original = {
    id: 1,
    name: "Water plants",
    emoji: "🪴",
    note: null,
    schedule: { kind: "everyN" as const, n: 3, unit: "day" as const, anchorDate: "2026-09-27", fromLastDone: false },
    pause: null,
    dueToday: true,
    slots: [{ id: 4, time: "07:00", mark: null }],
  };
  expect(countsFromToday(form({ kind: "everyN", n: 3 }), original)).toBe(false);
  expect(countsFromToday(form({ kind: "everyN", n: 4 }), original)).toBe(true);
  expect(countsFromToday(form({ kind: "everyN", n: 3, unit: "week" }), original)).toBe(true);
  expect(countsFromToday(form({ kind: "everyN", n: 3, fromLastDone: true }), original)).toBe(true);
  expect(countsFromToday(form({ kind: "everyN", n: 3 }), {
    ...original,
    schedule: { kind: "daily" },
  })).toBe(true);
});

test("editorBody sends private only when the form offers it", () => {
  expect(editorBody(form({ private: true })).private).toBe(true);
  expect(editorBody(form({ private: false })).private).toBe(false);
  expect("private" in editorBody(form())).toBe(false);
});

test("privateChoice offers Only me to the creator alone", () => {
  const chore = { createdBy: 3, private: true };
  expect(privateChoice(null, 3)).toBe(false);
  expect(privateChoice(chore, 3)).toBe(true);
  expect(privateChoice({ ...chore, private: false }, 3)).toBe(false);
  expect(privateChoice(chore, 1)).toBeUndefined();
  expect(privateChoice({ createdBy: null, private: false }, 3)).toBeUndefined();
});
