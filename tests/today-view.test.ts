import { describe, expect, test } from "bun:test";

import { todayView, allView, allDone, bellLabel, canSkip, missedLabel, muteRequest, skipLine, skipRequest, withSlotMark, type TodayData } from "../web/screens/Today";

const mark = { memberId: 1, markedAt: 1_790_000_000_000 };

function chore(id: number, name: string, dueToday: boolean, paused: boolean) {
  return {
    id,
    name,
    emoji: "🪴",
    note: null,
    schedule: { kind: "daily" as const },
    pause: paused ? { until: null } : null,
    dueToday,
    muted: false,
    overdue: null,
    skip: null,
    missed: 0,
    slots: [{ id: id * 10, time: "07:00", mark: null }],
  };
}

const ME = 1;
const skipBy = (memberId: number) => ({ date: "2026-09-27", memberId, skippedAt: 1_790_000_000_000 });

describe("Today chore helpers", () => {
  test("todayView keeps payload order, showing only due running chores and every paused chore", () => {
    const a = chore(1, "A", true, false);
    const b = chore(2, "B", false, false);
    const c = chore(3, "C", true, true);
    const d = chore(4, "D", false, true);

    expect(todayView([a, b, c, d], ME)).toEqual({ running: [a], skipped: [], paused: [c, d] });
  });

  test("allView keeps payload order and adds chores not due today between running and paused", () => {
    const a = chore(1, "A", true, false);
    const b = chore(2, "B", false, false);
    const c = chore(3, "C", true, true);
    const d = chore(4, "D", false, true);

    expect(allView([a, b, c, d], ME)).toEqual({ running: [a], notDue: [b], skipped: [], paused: [c, d] });
  });

  test("allDone requires a mark in every slot", () => {
    expect(allDone({ ...chore(1, "Two done", true, false), slots: [
      { id: 1, time: "07:00", mark },
      { id: 2, time: "19:00", mark },
    ] })).toBe(true);
    expect(allDone({ ...chore(2, "One left", true, false), slots: [
      { id: 3, time: "07:00", mark },
      { id: 4, time: "19:00", mark: null },
    ] })).toBe(false);
  });

  test("bellLabel describes whether a chore's alerts will be muted or turned back on", () => {
    expect(bellLabel("en", { name: "Plants", muted: false })).toBe("Mute alerts for Plants");
    expect(bellLabel("vi", { name: "Cây", muted: true })).toBe("Bật thông báo cho Cây");
  });

  test("muteRequest uses the personal mute route and reverses its method when already muted", () => {
    expect(muteRequest({ id: 42, muted: false })).toEqual({ method: "PUT", path: "/api/members/current/muted-chores/42" });
    expect(muteRequest({ id: 42, muted: true })).toEqual({ method: "DELETE", path: "/api/members/current/muted-chores/42" });
  });

  test("withSlotMark changes only the matching slot without changing its input", () => {
    const data = {
      now: 1_790_000_000_000,
      date: "2026-09-27",
      me: { memberId: 1, language: "en", alertsOn: true, role: "manager" },
      familyKey: "family-key",
      ownerMemberId: 1,
      members: [],
      chores: [{ ...chore(1, "Plants", true, false), slots: [
        { id: 1, time: "07:00", mark: null },
        { id: 2, time: "19:00", mark: null },
      ] }],
    } as TodayData;

    const updated = withSlotMark(data, data.date, 2, mark);

    expect(updated.chores[0].slots[1].mark).toEqual(mark);
    expect(updated.chores[0].slots[0]).toBe(data.chores[0].slots[0]);
    expect(data.chores[0].slots[1].mark).toBeNull();
    expect(updated).not.toBe(data);
  });

  test("overdue chores come first in stable order and are excluded from notDue", () => {
    const daily = chore(1, "Daily", true, false);
    const first = { ...chore(2, "First", false, false), overdue: { date: "2026-09-26", days: 1, slots: [{ id: 20, time: "07:00", mark: null }] } };
    const second = { ...chore(3, "Second", false, false), overdue: { date: "2026-09-25", days: 2, slots: [{ id: 30, time: "07:00", mark: null }] } };
    const waiting = chore(4, "Waiting", false, false);
    expect(todayView([daily, first, second, waiting], ME).running).toEqual([first, second, daily]);
    expect(allView([daily, first, second, waiting], ME)).toEqual({ running: [first, second, daily], notDue: [waiting], skipped: [], paused: [] });
  });

  test("withSlotMark changes the selected overdue date without touching today's slots", () => {
    const current = chore(1, "Plants", false, false);
    const overdue = { date: "2026-09-26", days: 1, slots: [{ id: 10, time: "07:00", mark: null }] };
    const data = { now: 1_790_000_000_000, date: "2026-09-27", me: { memberId: 1, language: "en", alertsOn: true, role: "manager" }, familyKey: "key", ownerMemberId: 1, members: [], chores: [{ ...current, overdue }] } as TodayData;
    const updated = withSlotMark(data, "2026-09-26", 10, mark);
    expect(updated.chores[0].overdue?.slots[0].mark).toEqual(mark);
    expect(updated.chores[0].slots).toBe(data.chores[0].slots);
    expect(data.chores[0].overdue?.slots[0].mark).toBeNull();
  });

  test("todayView hides a chore someone else skipped and greys out my own skip", () => {
    const open = chore(1, "Open", true, false);
    const mine = { ...chore(2, "Mine", true, false), skip: skipBy(ME) };
    const theirs = { ...chore(3, "Theirs", true, false), skip: skipBy(2) };
    const late = { ...chore(4, "Late", false, false), overdue: { date: "2026-09-26", days: 1, slots: [{ id: 40, time: "07:00", mark: null }] }, skip: skipBy(ME) };
    expect(todayView([open, mine, theirs, late], ME)).toEqual({ running: [open], skipped: [mine, late], paused: [] });
  });

  test("allView shows every skipped chore greyed, mine or not", () => {
    const open = chore(1, "Open", true, false);
    const mine = { ...chore(2, "Mine", true, false), skip: skipBy(ME) };
    const theirs = { ...chore(3, "Theirs", true, false), skip: skipBy(2) };
    expect(allView([open, mine, theirs], ME)).toEqual({ running: [open], notDue: [], skipped: [mine, theirs], paused: [] });
  });

  test("canSkip needs a running chore with one time, an open turn not done, and no skip", () => {
    expect(canSkip(chore(1, "Open", true, false))).toBe(true);
    expect(canSkip(chore(2, "Paused", true, true))).toBe(false);
    expect(canSkip(chore(3, "Not due", false, false))).toBe(false);
    expect(canSkip({ ...chore(4, "Skipped", true, false), skip: skipBy(2) })).toBe(false);
    expect(canSkip({ ...chore(5, "Done", true, false), slots: [{ id: 50, time: "07:00", mark }] })).toBe(false);
    expect(canSkip({ ...chore(6, "Feed the dog", true, false), slots: [{ id: 60, time: "07:00", mark: null }, { id: 61, time: "19:00", mark: null }] })).toBe(false);
    const late = { date: "2026-09-26", days: 1, slots: [{ id: 70, time: "07:00", mark: null }] };
    expect(canSkip({ ...chore(7, "Late", false, false), overdue: late })).toBe(true);
    expect(canSkip({ ...chore(8, "Late, today done", true, false), slots: [{ id: 80, time: "07:00", mark }], overdue: { ...late, slots: [{ id: 80, time: "07:00", mark: null }] } })).toBe(true);
  });

  test("skipRequest skips with PUT and undoes with DELETE on the chore's skip route", () => {
    expect(skipRequest({ id: 42, skip: null })).toEqual({ method: "PUT", path: "/api/chores/42/skip" });
    expect(skipRequest({ id: 42, skip: skipBy(ME) })).toEqual({ method: "DELETE", path: "/api/chores/42/skip" });
  });

  test("missedLabel says how many turns in a row were missed, and nothing for none", () => {
    expect(missedLabel("en", 0)).toBeNull();
    expect(missedLabel("en", 1)).toBe("Missed last time");
    expect(missedLabel("en", 3)).toBe("Missed 3 times in a row");
    expect(missedLabel("vi", 1)).toBe("Lần trước bị bỏ lỡ");
    expect(missedLabel("vi", 3)).toBe("Bỏ lỡ 3 lần liên tiếp");
  });

  test("skipLine names who skipped, and says you for my own skip", () => {
    const members = [{ id: 2, name: "Mom", color: "#F4C6D3", emoji: "🌸", role: "member" as const, removed: false, alertsOff: false }];
    expect(skipLine("en", 2, ME, members)).toBe("Skipped by Mom");
    expect(skipLine("vi", 2, ME, members)).toBe("Mom đã bỏ qua");
    expect(skipLine("en", ME, ME, members)).toBe("Skipped by you");
    expect(skipLine("vi", ME, ME, members)).toBe("Bạn đã bỏ qua");
  });
});
