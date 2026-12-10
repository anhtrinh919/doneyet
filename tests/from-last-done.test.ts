import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertChore, insertMark, insertMember, listTodayChores, openDb, skipTurn, updateChore } from "../src/db";
import type { Pusher } from "../src/push";
import { createReminders } from "../src/reminders";
import { runSetup } from "../src/setup";
import type { RepeatUnit } from "../src/shared/constants";
import { setNowOverride } from "../src/time";

// All dates and times are Vietnam wall time. 2026-09-27 is a Sunday.
const directories: string[] = [];
const databases: Database[] = [];

const vn = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);

function setup(n: number, unit: RepeatUnit) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-from-last-done-"));
  directories.push(dataDir);
  setNowOverride(vn("2026-09-27", "06:00"));
  runSetup(dataDir);
  const db = openDb(dataDir);
  databases.push(db);
  const member = insertMember(db, {
    familyId: 1,
    name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
  });
  if (!member.ok) throw new Error("Could not create member");
  const memberId = member.member.id;
  const choreId = insertChore(db, {
    familyId: 1,
    name: "Tưới cây", emoji: "🪴", note: null, createdAt: vn("2026-09-27", "06:00"),
    schedule: { kind: "everyN", n, unit, anchorDate: "2026-09-27", fromLastDone: true },
  }, ["07:00"]);
  const slotId = db.query<{ id: number }, [number]>("SELECT id FROM slot WHERE choreId = ?").get(choreId)!.id;
  const pusher: Pusher = { send() {}, sendRole() {}, sendInviteRequest() {}, sendSignupsPaused() {}, sendNewFamily() {}, idle: async () => {}, close() {} };
  const reminders = createReminders(db, pusher, () => {});
  let today = "2026-09-27";
  const at = (date: string, time: string) => {
    today = date;
    setNowOverride(vn(date, time));
    reminders.tick();
  };
  const chore = () => listTodayChores(db, today, memberId).find(({ id }) => id === choreId)!;
  const mark = (date: string) => {
    const result = insertMark(db, { date, slotId, memberId, markedAt: vn(today, "12:00") });
    expect(result.ok).toBe(true);
  };
  return { db, choreId, slotId, memberId, at, chore, mark };
}

afterEach(() => {
  while (databases.length) databases.pop()!.close();
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("counting from last done", () => {
  test("done three days late, the count restarts from the day it was done", () => {
    const f = setup(2, "day");
    f.at("2026-09-30", "08:00");
    expect(f.chore()).toMatchObject({ dueToday: false, overdue: { date: "2026-09-27", days: 3 }, missed: 0 });
    f.mark("2026-09-27");
    f.at("2026-09-30", "20:00");
    expect(f.chore().overdue?.date).toBe("2026-09-27");

    f.at("2026-10-01", "00:01");
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-10-02" }, dueToday: false, overdue: null });
    f.at("2026-10-02", "00:01");
    expect(f.chore().dueToday).toBe(true);
  });

  test("done on its day, the card stays until tomorrow", () => {
    const f = setup(2, "day");
    f.at("2026-09-27", "07:10");
    f.mark("2026-09-27");
    f.at("2026-09-27", "23:59");
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-09-27" }, dueToday: true });
    f.at("2026-09-28", "00:00");
    f.at("2026-09-28", "00:01");
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-09-29" }, dueToday: false, overdue: null });
  });

  test("a skip restarts the count from the day it was skipped", () => {
    const f = setup(1, "week");
    f.at("2026-09-28", "09:00");
    expect(skipTurn(f.db, f.choreId, f.memberId, vn("2026-09-28", "09:00")).ok).toBe(true);
    f.at("2026-09-29", "00:01");
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-10-05" }, dueToday: false, overdue: null, missed: 0 });
  });

  test("left undone, it stays late with no new turn and nothing missed", () => {
    const f = setup(1, "day");
    // A turn missed before the switch to counting from last done.
    f.db.run("INSERT INTO slotDay (date, slotId, time, paused) VALUES ('2026-09-26', ?, '07:00', 0)", [f.slotId]);
    for (const date of ["2026-09-28", "2026-09-29", "2026-09-30"]) f.at(date, "08:00");
    expect(f.chore()).toMatchObject({
      schedule: { anchorDate: "2026-09-27" }, dueToday: false, overdue: { date: "2026-09-27", days: 3 }, missed: 0,
    });
  });

  test("a turn that fell while the server was off still shows late", () => {
    const f = setup(2, "day");
    f.at("2026-09-27", "07:10");
    f.mark("2026-09-27");
    f.at("2026-09-28", "00:01");
    expect(f.chore().schedule).toMatchObject({ anchorDate: "2026-09-29" });
    // Off from 28 Sep until 2 Oct: the 29 Sep turn was never recorded.
    f.at("2026-10-02", "08:00");
    expect(f.chore()).toMatchObject({
      schedule: { anchorDate: "2026-09-29" }, dueToday: false, overdue: { date: "2026-09-29", days: 3 }, missed: 0,
    });
  });

  test("paused on its day, it comes back on the resume day", () => {
    const f = setup(3, "day");
    expect(updateChore(f.db, f.choreId, { pause: { paused: true, pausedUntil: "2026-09-30" } }, "2026-09-27",
      vn("2026-09-27", "06:00")).ok).toBe(true);
    for (const date of ["2026-09-28", "2026-09-29"]) {
      f.at(date, "08:00");
      expect(f.chore().overdue).toBeNull();
    }
    f.at("2026-09-30", "00:01");
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-09-30" }, pause: null, dueToday: true });
  });

  test("resumed late in the day, it is due again the next day", () => {
    const f = setup(3, "day");
    expect(updateChore(f.db, f.choreId, { pause: { paused: true, pausedUntil: null } }, "2026-09-27",
      vn("2026-09-27", "06:00")).ok).toBe(true);
    f.at("2026-09-29", "10:00");
    expect(updateChore(f.db, f.choreId, { pause: { paused: false, pausedUntil: null } }, "2026-09-29",
      vn("2026-09-29", "10:00")).ok).toBe(true);
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-09-29" }, dueToday: true });
    f.at("2026-09-30", "08:00");
    expect(f.chore()).toMatchObject({ schedule: { anchorDate: "2026-09-30" }, dueToday: true, overdue: null });
  });
});
