import { describe, expect, test } from "bun:test";

import type { HistoryChoreJson, HistoryOutcomeJson, MemberJson } from "../src/shared/constants";
import {
  chipList,
  dayHeading,
  daysForFetch,
  outcomeView,
  pageQuery,
  showEmpty,
  showNothingDue,
  showStarted,
} from "../web/screens/History";

const MOM: MemberJson = {
  id: 1, name: "Mom", color: "#F4C6D3", emoji: "🌸", role: "member", removed: false, alertsOff: false,
};
const ME_ID = 2;
const MEMBERS = [MOM];
const HCM = "Asia/Ho_Chi_Minh";

describe("dayHeading", () => {
  test("the date right before today reads Yesterday", () => {
    expect(dayHeading("en", "2026-09-27", "2026-09-28")).toBe("Yesterday");
  });
  test("Yesterday translates", () => {
    expect(dayHeading("vi", "2026-09-27", "2026-09-28")).toBe("Hôm qua");
  });
  test("any other day reads the full date line", () => {
    expect(dayHeading("en", "2026-09-25", "2026-09-28")).toBe("Friday, 25 September");
  });
});

describe("outcomeView", () => {
  test("my own mark reads You", () => {
    const outcome: HistoryOutcomeJson = { kind: "done", memberId: ME_ID, markedAt: Date.UTC(2026, 8, 27, 0, 0) };
    expect(outcomeView("en", outcome, MEMBERS, ME_ID, HCM)).toEqual({
      kind: "done", memberId: ME_ID, name: "You", time: "7:00",
    });
  });
  test("someone else's mark reads their name without a late flag", () => {
    const outcome: HistoryOutcomeJson = { kind: "done", memberId: MOM.id, markedAt: Date.UTC(2026, 8, 27, 1, 0) };
    expect(outcomeView("en", outcome, MEMBERS, ME_ID, HCM)).toEqual({
      kind: "done", memberId: MOM.id, name: "Mom", time: "8:00",
    });
  });
  test("a cross-day completion shows the actual date in the family zone with its time", () => {
    const outcome: HistoryOutcomeJson = { kind: "done", memberId: MOM.id, markedAt: Date.parse("2026-09-28T08:15:00+07:00") };
    const english = outcomeView("en", outcome, MEMBERS, ME_ID, HCM, "2026-09-27");
    const vietnamese = outcomeView("vi", outcome, MEMBERS, ME_ID, HCM, "2026-09-27");
    expect(english.kind).toBe("done");
    expect(vietnamese.kind).toBe("done");
    if (english.kind !== "done" || vietnamese.kind !== "done") throw new Error("Expected completed outcomes");
    expect(english.time).toBe("8:15, 28 Sep");
    expect(vietnamese.time).toBe("8:15, 28/9");
    expect(outcomeView("en", outcome, MEMBERS, ME_ID, HCM, "2026-09-28")).toEqual({ kind: "done", memberId: MOM.id, name: "Mom", time: "8:15" });
  });
  test("a New York family sees its own clock: 01:15 UTC on the 28th is 21:15 on the 27th", () => {
    const outcome: HistoryOutcomeJson = { kind: "done", memberId: MOM.id, markedAt: Date.UTC(2026, 8, 28, 1, 15) };
    expect(outcomeView("en", outcome, MEMBERS, ME_ID, "America/New_York", "2026-09-27")).toEqual({
      kind: "done", memberId: MOM.id, name: "Mom", time: "21:15",
    });
  });
  test("paused passes through untouched", () => {
    expect(outcomeView("en", { kind: "paused" }, MEMBERS, ME_ID, HCM)).toEqual({ kind: "paused" });
  });
  test("a skip names who skipped, and says you for my own", () => {
    expect(outcomeView("en", { kind: "skipped", memberId: MOM.id }, MEMBERS, ME_ID, HCM)).toEqual({ kind: "skipped", label: "Skipped by Mom" });
    expect(outcomeView("vi", { kind: "skipped", memberId: MOM.id }, MEMBERS, ME_ID, HCM)).toEqual({ kind: "skipped", label: "Mom đã bỏ qua" });
    expect(outcomeView("en", { kind: "skipped", memberId: ME_ID }, MEMBERS, ME_ID, HCM)).toEqual({ kind: "skipped", label: "Skipped by you" });
  });
  test("not done passes through untouched", () => {
    expect(outcomeView("en", { kind: "notDone" }, MEMBERS, ME_ID, HCM)).toEqual({ kind: "notDone" });
  });
});

describe("chipList", () => {
  const chores: HistoryChoreJson[] = [
    { id: 1, name: "Feed the dog", emoji: "🐶", deleted: false },
    { id: 2, name: "Water plants", emoji: "🪴", deleted: true },
  ];
  test("All comes first, then every chore in the given order", () => {
    expect(chipList("en", chores)).toEqual([
      { choreId: null, label: "All", emoji: null },
      { choreId: 1, label: "Feed the dog", emoji: "🐶" },
      { choreId: 2, label: "Water plants", emoji: "🪴" },
    ]);
  });
});

describe("showNothingDue", () => {
  test("an empty day, unfiltered, shows the quiet line", () => {
    expect(showNothingDue(0, false)).toBe(true);
  });
  test("an empty day never shows it while filtered", () => {
    expect(showNothingDue(0, true)).toBe(false);
  });
  test("a day with lines never shows it", () => {
    expect(showNothingDue(2, false)).toBe(false);
  });
});

describe("showEmpty", () => {
  test("today equal to the start date is the family's first day", () => {
    expect(showEmpty("2026-09-16", "2026-09-16")).toBe(true);
  });
  test("any later today is not empty", () => {
    expect(showEmpty("2026-09-28", "2026-09-16")).toBe(false);
  });
});

describe("showStarted", () => {
  test("a null cursor means the start date is already on the page", () => {
    expect(showStarted(null)).toBe(true);
  });
  test("a cursor means there is more to load", () => {
    expect(showStarted("2026-09-16")).toBe(false);
  });
});

describe("pageQuery", () => {
  test("no filter, first page", () => {
    expect(pageQuery(null, null)).toBe("/api/history");
  });
  test("an older page keeps the cursor", () => {
    expect(pageQuery(null, "2026-09-20")).toBe("/api/history?before=2026-09-20");
  });
  test("a chore filter adds choreId", () => {
    expect(pageQuery(3, null)).toBe("/api/history?choreId=3");
  });
  test("both together", () => {
    expect(pageQuery(3, "2026-09-20")).toBe("/api/history?before=2026-09-20&choreId=3");
  });
});

describe("daysForFetch", () => {
  const dayA = { date: "2026-09-27", lines: [] };
  const dayB = { date: "2026-09-26", lines: [] };
  test("nothing loaded yet: the new page is the whole list", () => {
    expect(daysForFetch(null, null, [dayA])).toEqual([dayA]);
  });
  test("same filter appends older days after the loaded ones", () => {
    expect(daysForFetch({ choreId: null, days: [dayA] }, null, [dayB])).toEqual([dayA, dayB]);
  });
  test("a new filter starts over, dropping the old filter's days", () => {
    expect(daysForFetch({ choreId: null, days: [dayA] }, 5, [dayB])).toEqual([dayB]);
  });
});
