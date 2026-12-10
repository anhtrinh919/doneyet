import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { setNowOverride } from "../src/time";
import { createFamily, deleteChore, deleteMark, insertChore, insertMark, openDb, recordToday, updateChore } from "../src/db";

const vn = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const TODAY = "2026-09-28";
const at = (time: string) => vn(TODAY, time);

const open: { dir: string; db: Database }[] = [];

function family(): Database {
  const dir = mkdtempSync(join(tmpdir(), "toggle-slotday-"));
  const db = openDb(dir);
  open.push({ dir, db });
  setNowOverride(at("00:01"));
  createFamily(db, { familyKey: "k", vapidPublicKey: "p", vapidPrivateKey: "q", createdAt: vn("2026-09-20", "09:00"), name: "Smiths", timeZone: "Asia/Ho_Chi_Minh" });
  db.run("INSERT INTO member (name, nameKey, color, emoji, language, createdAt, familyId) VALUES ('Papa', 'papa', '#fff', '🌸', 'vi', 1, 1)");
  return db;
}

/** A chore write at a clock time; the db write records today itself. */
function write<T>(db: Database, time: string, change: () => T): T {
  setNowOverride(at(time));
  return change();
}

const addDaily = (db: Database, time: string, times: string[]) =>
  write(db, time, () => insertChore(db, { familyId: 1, name: "Tưới cây", emoji: "🪴", note: null, schedule: { kind: "daily" }, createdAt: at(time) }, times));

const rows = (db: Database) => db.query(
  "SELECT date, slotId, time, paused, reminder, late, overdueSentOn, lateStart FROM slotDay ORDER BY date, slotId",
).all();

function clockReads(change: () => void): number {
  const realDateNow = Date.now;
  let reads = 0;
  setNowOverride(null);
  Date.now = () => {
    reads += 1;
    return at("06:00");
  };
  try {
    change();
    return reads;
  } finally {
    Date.now = realDateNow;
    setNowOverride(at("06:00"));
  }
}

afterEach(() => {
  setNowOverride(null);
  for (const { dir, db } of open.splice(0)) {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("recordToday", () => {
  test("a tick inserts today's due rows with open claims", () => {
    const db = family();
    insertChore(db, { familyId: 1, name: "A", emoji: "🪴", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00", "19:00"]);
    insertChore(db, { familyId: 1, name: "B", emoji: "🪴", note: null, schedule: { kind: "weekdays", weekdays: [2] }, createdAt: 1 }, ["08:00"]);
    recordToday(db, 1, at("06:00"), "tick");
    // 2026-09-28 is a Monday, so the Tuesday chore is not due.
    expect(rows(db)).toEqual([
      { date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 },
      { date: TODAY, slotId: 2, time: "19:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 },
    ]);
  });

  test("a 07:00 slot added at 07:30 skips its reminder only", () => {
    const db = family();
    addDaily(db, "07:30", ["07:00"]);
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: null, overdueSentOn: null, lateStart: 1 }]);
  });

  test("a 07:00 slot added at 08:10 skips both alerts", () => {
    const db = family();
    addDaily(db, "08:10", ["07:00"]);
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 1 }]);
  });

  test("at exactly its time a newly due slot skips the alert", () => {
    const db = family();
    addDaily(db, "07:00", ["07:00", "08:00"]);
    expect(rows(db)).toEqual([
      { date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: null, overdueSentOn: null, lateStart: 1 },
      { date: TODAY, slotId: 2, time: "08:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 },
    ]);
    const other = family();
    addDaily(other, "08:00", ["07:00"]);
    expect(rows(other)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 1 }]);
  });

  test("a time change resets claims to the new time", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00"]);
    db.run("UPDATE slotDay SET reminder = 'sent'");
    write(db, "07:10", () => updateChore(db, id, { slots: [{ id: 1, time: "09:00" }] }, TODAY, at("07:10")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "09:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 }]);
    write(db, "07:10", () => updateChore(db, id, { slots: [{ id: 1, time: "06:00" }] }, TODAY, at("07:10")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "06:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 0 }]);
  });

  test("a late-start slot moved later than now can be late again", () => {
    const db = family();
    const id = addDaily(db, "20:00", ["07:00"]);
    write(db, "20:10", () => updateChore(db, id, { slots: [{ id: 1, time: "22:00" }] }, TODAY, at("20:10")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "22:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 }]);
  });

  test("a tick also resets claims when the time changed", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00"]);
    db.run("UPDATE slotDay SET reminder = 'sent'");
    updateChore(db, id, { slots: [{ id: 1, time: "09:00" }] }, TODAY, at("07:10"));
    recordToday(db, 1, at("07:10"), "tick");
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "09:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 }]);
  });

  test("pause keeps a sent claim; resume after the late time skips late", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00"]);
    db.run("UPDATE slotDay SET reminder = 'sent'");
    write(db, "07:30", () => updateChore(db, id, { pause: { paused: true, pausedUntil: null } }, TODAY, at("07:30")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 1, reminder: "sent", late: null, overdueSentOn: null, lateStart: 0 }]);
    write(db, "07:40", () => updateChore(db, id, { pause: { paused: false, pausedUntil: null } }, TODAY, at("07:40")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "sent", late: null, overdueSentOn: null, lateStart: 1 }]);
    write(db, "07:45", () => updateChore(db, id, { pause: { paused: true, pausedUntil: null } }, TODAY, at("07:45")));
    write(db, "08:10", () => updateChore(db, id, { pause: { paused: false, pausedUntil: null } }, TODAY, at("08:10")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "sent", late: "skipped", overdueSentOn: null, lateStart: 1 }]);
  });

  test("a deleted chore keeps its marked row and drops the unmarked one", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00", "19:00"]);
    insertMark(db, { date: TODAY, slotId: 1, memberId: 1, markedAt: at("07:05") });
    write(db, "07:30", () => deleteChore(db, id, at("07:30")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 }]);
  });

  test("a mark today on a slot no longer live still gets a row", () => {
    const db = family();
    insertChore(db, { familyId: 1, name: "A", emoji: "🪴", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
    insertMark(db, { date: TODAY, slotId: 1, memberId: 1, markedAt: at("07:05") });
    deleteChore(db, 1, at("07:30"));
    db.run("DELETE FROM slotDay"); // as after a v1 upgrade: the mark exists, its row does not
    recordToday(db, 1, at("08:00"), "tick");
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 0 }]);
  });

  test("a schedule edit that makes today not due drops only unmarked rows", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00", "19:00"]);
    insertMark(db, { date: TODAY, slotId: 1, memberId: 1, markedAt: at("07:05") });
    // 2026-09-28 is a Monday; Tuesday-only makes today not due.
    write(db, "10:00", () => updateChore(db, id, { schedule: { kind: "weekdays", weekdays: [2] } }, TODAY, at("10:00")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 }]);
  });

  test("a resume after the time skips a reminder never sent", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00"]);
    write(db, "06:30", () => updateChore(db, id, { pause: { paused: true, pausedUntil: null } }, TODAY, at("06:30")));
    write(db, "07:20", () => updateChore(db, id, { pause: { paused: false, pausedUntil: null } }, TODAY, at("07:20")));
    expect(rows(db)).toEqual([{ date: TODAY, slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: null, overdueSentOn: null, lateStart: 1 }]);
  });

  test("rows for other dates are never touched", () => {
    const db = family();
    db.run("INSERT INTO chore (name, emoji, scheduleKind, createdAt) VALUES ('X', '🪴', 'daily', 1)");
    db.run("INSERT INTO slot (choreId, time) VALUES (1, '07:00')");
    db.run("INSERT INTO slotDay(date, slotId, time, paused, reminder, late) VALUES ('2026-09-27', 1, '06:00', 0, 'sent', 'sent')");
    db.run("UPDATE chore SET deletedAt = 5");
    recordToday(db, 1, at("09:00"), "write");
    expect(rows(db)).toEqual([{ date: "2026-09-27", slotId: 1, time: "06:00", paused: 0, reminder: "sent", late: "sent", overdueSentOn: null, lateStart: 0 }]);
  });

  test("a write behind recordedThrough does not rewrite that past day", () => {
    const db = family();
    db.run("INSERT INTO chore (name, emoji, scheduleKind, createdAt, familyId) VALUES ('X', '🪴', 'daily', 1, 1)");
    db.run("INSERT INTO slot (choreId, time) VALUES (1, '07:00')");
    db.run("INSERT INTO slotDay(date, slotId, time, paused, reminder, late) VALUES ('2026-09-27', 1, '07:00', 0, NULL, NULL)");
    db.run("UPDATE family SET recordedThrough = '2026-09-28'");
    setNowOverride(vn("2026-09-27", "10:00"));

    deleteChore(db, 1, vn("2026-09-27", "10:00"));

    expect(rows(db)).toEqual([
      { date: "2026-09-27", slotId: 1, time: "07:00", paused: 0, reminder: null, late: null, overdueSentOn: null, lateStart: 0 },
    ]);
  });

  test("each chore write and undo reads the clock once", () => {
    const db = family();
    const id = addDaily(db, "06:00", ["07:00"]);
    insertMark(db, { date: TODAY, slotId: 1, memberId: 1, markedAt: at("06:00") });

    expect(clockReads(() => { updateChore(db, id, { name: "B" }, TODAY, at("06:00")); })).toBe(1);
    expect(clockReads(() => { deleteMark(db, TODAY, 1, 1); })).toBe(1);
    expect(clockReads(() => { deleteChore(db, id, at("06:00")); })).toBe(1);
    expect(clockReads(() => {
      insertChore(db, {
        familyId: 1,
        name: "C", emoji: "🪴", note: null, schedule: { kind: "daily" }, createdAt: at("06:00"),
      }, ["08:00"]);
    })).toBe(1);
  });
});
