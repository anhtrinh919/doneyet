import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deleteMark, insertChore, insertMark, insertMember, openDb, startFamily } from "../src/db";
import type { PushEvent, Pusher } from "../src/push";
import { createReminders } from "../src/reminders";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { now, setNowOverride } from "../src/time";

const DATE = "2026-09-27";
const directories: string[] = [];
const databases: Database[] = [];
const servers: ReturnType<typeof startServer>[] = [];

/** Vietnam wall time on 2026-09-27 (or another day) as epoch ms. */
function vn(hour: number, minute: number, day = 27): number {
  return Date.UTC(2026, 8, day, hour, minute) - 7 * 60 * 60 * 1000;
}

function setup(times = ["07:00"]) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-reminders-"));
  directories.push(dataDir);
  setNowOverride(vn(6, 0));
  runSetup(dataDir);
  const db = openDb(dataDir);
  databases.push(db);
  const choreId = insertChore(
    db,
    { familyId: 1, name: "Cho chó ăn", emoji: "🐶", note: null, schedule: { kind: "daily" }, createdAt: vn(6, 0) },
    times,
  );
  const member = insertMember(db, {
    familyId: 1,
    name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
  });
  if (!member.ok) throw new Error("Could not create member");
  const slotId = (time: string) =>
    db.query<{ id: number }, [string]>("SELECT id FROM slot WHERE time = ?").get(time)!.id;
  const events: PushEvent[] = [];
  const logs: string[] = [];
  const pusher: Pusher = { send: (event) => events.push(event), sendRole() {}, sendInviteRequest() {}, sendSignupsPaused() {}, sendNewFamily() {}, idle: async () => {}, close() {} };
  const reminders = createReminders(db, pusher, (line) => logs.push(line));
  const at = (hour: number, minute: number, day = 27) => {
    setNowOverride(vn(hour, minute, day));
    reminders.tick();
  };
  const row = (time: string, date = DATE) => db
    .query<{ reminder: string | null; late: string | null; paused: number }, [string, number]>(
      "SELECT reminder, late, paused FROM slotDay WHERE date = ? AND slotId = ?",
    )
    .get(date, slotId(time));
  const event = (kind: "reminder" | "late", time = "07:00") => ({
    kind, date: DATE, slotId: slotId(time), choreId, choreName: "Cho chó ăn", choreEmoji: "🐶", slotTime: time,
  });
  return { dataDir, db, choreId, memberId: member.member.id, slotId, events, logs, pusher, at, row, event };
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  while (databases.length) databases.pop()!.close();
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("reminder tick", () => {
  test("a weekly chore gets its reminder but no hour-late alert", () => {
    const f = setup();
    f.db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = ?", [f.choreId]);
    f.at(7, 0);
    f.at(8, 0);
    expect(f.events).toEqual([f.event("reminder")]);
  });

  for (const schedule of ["scheduleKind = 'weekdays', weekdays = 127", "scheduleKind = 'everyN', everyN = 1, everyUnit = 'day', anchorDate = '2026-09-27'"]) {
    test(`every-day equivalent ${schedule} keeps its hour-late alert`, () => {
      const f = setup();
      f.db.run(`UPDATE chore SET ${schedule} WHERE id = ?`, [f.choreId]);
      f.at(7, 0);
      f.at(8, 0);
      expect(f.events).toEqual([f.event("reminder"), f.event("late")]);
    });
  }

  test("a missed weekly slot alerts once per overdue day across independent database connections", () => {
    const f = setup();
    f.db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = ?", [f.choreId]);
    f.at(7, 0);
    f.events.length = 0;
    setNowOverride(vn(6, 59, 28));
    createReminders(f.db, f.pusher, () => {}).tick();
    expect(f.events).toEqual([]);
    setNowOverride(vn(7, 0, 28));
    createReminders(f.db, f.pusher, () => {}).tick();
    const second = openDb(f.dataDir);
    databases.push(second);
    createReminders(second, f.pusher, () => {}).tick();
    expect(f.events).toEqual([{ ...f.event("reminder"), kind: "overdue", days: 1 }]);
    setNowOverride(vn(7, 0, 29));
    createReminders(f.db, f.pusher, () => {}).tick();
    expect(f.events).toEqual([
      { ...f.event("reminder"), kind: "overdue", days: 1 },
      { ...f.event("reminder"), kind: "overdue", days: 2 },
    ]);
  });

  for (const reason of ["marked", "paused", "next turn", "catch-up hour passed", "after 21:00"] as const) {
    test(`no overdue alert when ${reason}`, () => {
      const f = setup(reason === "after 21:00" ? ["21:01"] : ["07:00"]);
      f.db.run("UPDATE chore SET scheduleKind = 'everyN', everyN = 2, everyUnit = 'day', anchorDate = '2026-09-27' WHERE id = ?", [f.choreId]);
      f.at(6, 0);
      if (reason === "marked") insertMark(f.db, { date: DATE, slotId: f.slotId("07:00"), memberId: f.memberId, markedAt: vn(7, 5) });
      if (reason === "paused") f.db.run("UPDATE chore SET paused = 1 WHERE id = ?", [f.choreId]);
      setNowOverride(vn(reason === "after 21:00" ? 21 : reason === "catch-up hour passed" ? 8 : 7, reason === "after 21:00" ? 1 : 0, reason === "next turn" ? 29 : 28));
      createReminders(f.db, f.pusher, () => {}).tick();
      expect(f.events.filter((event) => event.kind === "overdue")).toEqual([]);
    });
  }

  test("the overdue catch-up hour ends exactly at slot time plus one hour", () => {
    for (const minute of [59, 60]) {
      const f = setup();
      f.db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = ?", [f.choreId]);
      f.at(6, 0);
      setNowOverride(vn(7, minute, 28));
      createReminders(f.db, f.pusher, () => {}).tick();
      expect(f.events.filter((event) => event.kind === "overdue")).toHaveLength(minute === 59 ? 1 : 0);
    }
  });

  test("no overdue alert after 21:00, even inside a 20:30 slot's catch-up hour", () => {
    const f = setup(["20:30"]);
    f.db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = ?", [f.choreId]);
    f.at(6, 0);
    setNowOverride(vn(21, 15, 28));
    createReminders(f.db, f.pusher, () => {}).tick();
    expect(f.events.filter((event) => event.kind === "overdue")).toEqual([]);
  });

  test("an overdue alert may go out at exactly 21:00", () => {
    const f = setup(["21:00"]);
    f.db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = ?", [f.choreId]);
    f.at(6, 0);
    setNowOverride(vn(21, 0, 28));
    createReminders(f.db, f.pusher, () => {}).tick();
    expect(f.events).toEqual([{ ...f.event("reminder", "21:00"), kind: "overdue", days: 1 }]);
  });

  const allDayChore = (db: Database, createdAt: number) => insertChore(db, {
    familyId: 1,
    name: "Lau nhà", emoji: "🧹", note: null, schedule: { kind: "weekdays", weekdays: [7] }, createdAt,
  }, []);
  const alertsFor = (events: PushEvent[], choreId: number) => events.filter((event) => event.choreId === choreId)
    .map((event) => ({ kind: event.kind, date: event.date, slotTime: event.slotTime, ...("days" in event ? { days: event.days } : {}) }));

  test("an all-day chore reminds at 08:00, sends no hour-late alert, and is a day late at 08:00 next day", () => {
    const f = setup();
    const choreId = allDayChore(f.db, vn(6, 0));
    for (const [hour, minute] of [[7, 59], [8, 0], [9, 0], [9, 1]]) f.at(hour, minute);
    expect(alertsFor(f.events, choreId)).toEqual([{ kind: "reminder", date: DATE, slotTime: null }]);
    f.at(7, 59, 28);
    f.at(8, 0, 28);
    expect(alertsFor(f.events, choreId)).toEqual([
      { kind: "reminder", date: DATE, slotTime: null },
      { kind: "overdue", date: DATE, slotTime: null, days: 1 },
    ]);
  });

  test("each recorded day of an all-day chore says it was all day, even a day the server was off", () => {
    const f = setup();
    const sunday = allDayChore(f.db, vn(6, 0));
    const monday = insertChore(f.db, {
      familyId: 1,
      name: "Rửa xe", emoji: "🚗", note: null, schedule: { kind: "weekdays", weekdays: [1] }, createdAt: vn(6, 0),
    }, []);
    f.at(8, 0);
    f.at(8, 0, 29); // off all of Monday 28 Sep
    expect(f.db.query(`
      SELECT slotDay.date, slot.choreId, slotDay.allDay FROM slotDay JOIN slot ON slot.id = slotDay.slotId
      WHERE slot.choreId IN (?, ?) ORDER BY slotDay.date
    `).all(sunday, monday)).toEqual([
      { date: DATE, choreId: sunday, allDay: 1 },
      { date: "2026-09-28", choreId: monday, allDay: 1 },
    ]);
  });

  test("an all-day chore added at 10:00 on its day is a day late tomorrow", () => {
    const f = setup();
    f.at(10, 0);
    const choreId = allDayChore(f.db, vn(10, 0));
    f.at(10, 1);
    f.at(8, 0, 28);
    expect(alertsFor(f.events, choreId)).toEqual([{ kind: "overdue", date: DATE, slotTime: null, days: 1 }]);
  });

  test("sends one reminder at 07:00 and one late alert at 08:00, even across ticks and a second process", () => {
    const f = setup();
    f.at(6, 59);
    expect(f.events).toEqual([]);
    f.at(7, 0);
    expect(f.events).toEqual([f.event("reminder")]);
    f.at(7, 0);
    const second = openDb(f.dataDir);
    databases.push(second);
    const secondEvents: PushEvent[] = [];
    createReminders(second, { ...f.pusher, send: (e) => secondEvents.push(e) }, () => {}).tick();
    f.at(7, 59);
    expect(f.events).toHaveLength(1);
    expect(secondEvents).toEqual([]);
    f.at(8, 0);
    f.at(8, 1);
    expect(f.events).toEqual([f.event("reminder"), f.event("late")]);
    expect(f.row("07:00")).toEqual({ reminder: "sent", late: "sent", paused: 0 });
  });

  test("a slot marked at 06:50 sends nothing all day", () => {
    const f = setup();
    insertMark(f.db, { date: DATE, slotId: f.slotId("07:00"), memberId: f.memberId, markedAt: vn(6, 50) });
    for (const [hour, minute] of [[6, 50], [7, 0], [8, 0], [21, 0]]) f.at(hour, minute);
    expect(f.events).toEqual([]);
    expect(f.row("07:00")).toEqual({ reminder: "skipped", late: "skipped", paused: 0 });
  });

  test("marked at 07:30 and undone at 07:45 still sends the late alert at 08:00", () => {
    const f = setup();
    f.at(7, 0);
    setNowOverride(vn(7, 30));
    insertMark(f.db, { date: DATE, slotId: f.slotId("07:00"), memberId: f.memberId, markedAt: vn(7, 30) });
    f.at(7, 30);
    setNowOverride(vn(7, 45));
    deleteMark(f.db, DATE, f.slotId("07:00"), f.memberId);
    f.at(7, 45);
    f.at(8, 0);
    expect(f.events).toEqual([f.event("reminder"), f.event("late")]);
  });

  test("marked before 07:00 and undone at 07:10 sends no reminder", () => {
    const f = setup();
    insertMark(f.db, { date: DATE, slotId: f.slotId("07:00"), memberId: f.memberId, markedAt: vn(6, 50) });
    f.at(7, 0);
    setNowOverride(vn(7, 10));
    deleteMark(f.db, DATE, f.slotId("07:00"), f.memberId);
    f.at(7, 10);
    f.at(7, 59);
    expect(f.events).toEqual([]);
    expect(f.row("07:00")).toEqual({ reminder: "skipped", late: null, paused: 0 });
  });

  test("a first tick at 07:20 sends the missed reminder", () => {
    const f = setup();
    f.at(7, 20);
    expect(f.events).toEqual([f.event("reminder")]);
  });

  test("a first tick at 08:30 sends only the late alert", () => {
    const f = setup();
    f.at(8, 30);
    expect(f.events).toEqual([f.event("late")]);
    expect(f.row("07:00")).toEqual({ reminder: "skipped", late: "sent", paused: 0 });
  });

  test("no late alert after 21:00", () => {
    const f = setup(["20:00", "20:30"]);
    f.at(20, 0);
    expect(f.events).toEqual([f.event("reminder", "20:00")]);
    f.at(20, 30);
    f.at(21, 0);
    f.at(21, 30);
    f.at(23, 59);
    expect(f.events).toEqual([f.event("reminder", "20:00"), f.event("reminder", "20:30"), f.event("late", "20:00")]);
    expect(f.row("20:30")).toEqual({ reminder: "sent", late: "skipped", paused: 0 });
  });

  test("a 19:00 slot with the first tick at 21:30 gets nothing", () => {
    const f = setup(["19:00"]);
    f.at(21, 30);
    expect(f.events).toEqual([]);
    expect(f.row("19:00")).toEqual({ reminder: "skipped", late: "skipped", paused: 0 });
  });

  test("a 20:00 slot first ticked at 21:30 gets nothing", () => {
    const f = setup(["20:00"]);
    f.at(21, 30);
    expect(f.events).toEqual([]);
    expect(f.row("20:00")).toEqual({ reminder: "skipped", late: "skipped", paused: 0 });
  });

  test("a paused chore sends nothing", () => {
    const f = setup();
    f.db.query("UPDATE chore SET paused = 1 WHERE id = ?").run(f.choreId);
    f.at(7, 0);
    f.at(8, 0);
    expect(f.events).toEqual([]);
    expect(f.row("07:00")).toEqual({ reminder: "skipped", late: "skipped", paused: 1 });
  });

  test("fills missed dates as skipped and sends nothing for them", () => {
    const f = setup();
    f.db.query("UPDATE chore SET paused = 1, pausedUntil = '2026-09-26' WHERE id = ?").run(f.choreId);
    f.db.run("UPDATE family SET recordedThrough = '2026-09-24'");
    f.at(6, 0);
    expect(f.events).toEqual([]);
    expect(f.row("07:00", "2026-09-25")).toEqual({ reminder: "skipped", late: "skipped", paused: 1 });
    expect(f.row("07:00", "2026-09-26")).toEqual({ reminder: "skipped", late: "skipped", paused: 0 });
    expect(f.row("07:00", "2026-09-24")).toBeNull();
    expect(f.row("07:00")).toEqual({ reminder: null, late: null, paused: 0 });
    expect(f.db.query("SELECT recordedThrough FROM family").get()).toEqual({ recordedThrough: DATE });
  });

  test("a first tick two days after setup fills dates from creation when recordedThrough is null", () => {
    const f = setup();
    f.db.run("DELETE FROM slotDay");
    setNowOverride(vn(8, 30, 29));

    createReminders(f.db, f.pusher, (line) => f.logs.push(line)).tick();

    expect(f.db.query(`
      SELECT date, reminder, late FROM slotDay
      WHERE date IN ('2026-09-27', '2026-09-28')
      ORDER BY date
    `).all()).toEqual([
      { date: "2026-09-27", reminder: "skipped", late: "skipped" },
      { date: "2026-09-28", reminder: "skipped", late: "skipped" },
    ]);
    expect(f.events.map(({ kind, date }) => ({ kind, date }))).toEqual([
      { kind: "late", date: "2026-09-29" },
    ]);
  });

  test("missed dates skip deleted chores and removed slots", () => {
    const f = setup(["07:00", "08:00"]);
    const deleted = insertChore(
      f.db, { familyId: 1, name: "Tưới cây", emoji: "🌱", note: null, schedule: { kind: "daily" }, createdAt: vn(6, 0) }, ["09:00"],
    );
    f.db.query("UPDATE chore SET deletedAt = ? WHERE id = ?").run(vn(6, 0), deleted);
    f.db.query("UPDATE slot SET removedAt = ? WHERE time = '08:00'").run(vn(6, 0));
    f.db.run("UPDATE family SET recordedThrough = '2026-09-25'");
    f.at(6, 0);
    expect(f.row("07:00", "2026-09-26")).toEqual({ reminder: "skipped", late: "skipped", paused: 0 });
    expect(f.row("08:00", "2026-09-26")).toBeNull();
    expect(f.row("09:00", "2026-09-26")).toBeNull();
  });

  test("a clock behind recordedThrough logs CLOCK_BEHIND and writes and sends nothing", () => {
    const f = setup();
    f.db.run("UPDATE family SET recordedThrough = '2026-09-28'");
    f.db.run("DELETE FROM slotDay");
    f.at(8, 0);
    f.at(8, 1);
    expect(f.events).toEqual([]);
    expect(f.logs).toEqual(["CLOCK_BEHIND"]); // once, not every minute
    expect(f.db.query("SELECT COUNT(*) AS n FROM slotDay").get()).toEqual({ n: 0 });
    expect(f.db.query("SELECT recordedThrough FROM family").get()).toEqual({ recordedThrough: "2026-09-28" });
  });

  test("a failing tick rolls back, logs TICK_FAILED, and the next tick retries", () => {
    const f = setup();
    f.db.run("CREATE TRIGGER boom BEFORE UPDATE ON family BEGIN SELECT RAISE(ABORT, 'boom'); END");
    f.at(7, 0);
    expect(f.events).toEqual([]);
    expect(f.logs).toEqual(["TICK_FAILED boom"]);
    expect(f.row("07:00")).toEqual({ reminder: null, late: null, paused: 0 }); // rolled back: no claim
    f.db.run("DROP TRIGGER boom");
    f.at(7, 1);
    expect(f.events).toEqual([f.event("reminder")]);
  });

  test("the server ticks at start and on PUT /__test/now", async () => {
    const f = setup();
    setNowOverride(vn(7, 20));
    const server = startServer({ dataDir: f.dataDir, port: 0, test: true });
    servers.push(server);
    expect(f.row("07:00")).toEqual({ reminder: "sent", late: null, paused: 0 });
    const response = await fetch(new URL("/__test/now", server.url), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ now: vn(8, 0) }),
    });
    expect(response.status).toBe(204);
    expect(f.row("07:00")).toEqual({ reminder: "sent", late: "sent", paused: 0 });
  });
});

describe("families in their own time zones", () => {
  const NEW_YORK = "America/New_York";

  /** Family 1 from setup (the server zone the tests pin, Asia/Ho_Chi_Minh), plus one family in New York. */
  function twoFamilies(nyStartedAt: number) {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-reminders-zones-"));
    directories.push(dataDir);
    setNowOverride(nyStartedAt);
    runSetup(dataDir);
    const db = openDb(dataDir);
    databases.push(db);
    const started = db.transaction(() => startFamily(db, {
      code: null, familyKey: "ny-key", name: "The Parkers", timeZone: NEW_YORK,
      member: { name: "Pat", color: "#F4C6D3", emoji: "🌸", language: "en", createdAt: nyStartedAt },
      sample: { name: "Water plants", emoji: "🪴" },
    })).immediate();
    if (!started.ok) throw new Error("Could not start the New York family");
    const nyId = started.family.id;
    const events: PushEvent[] = [];
    const pusher: Pusher = { send: (event) => events.push(event), sendRole() {}, sendInviteRequest() {}, sendSignupsPaused() {}, sendNewFamily() {}, idle: async () => {}, close() {} };
    const reminders = createReminders(db, pusher, () => {});
    const tickAt = (ms: number) => {
      setNowOverride(ms);
      reminders.tick();
    };
    const chore = (familyId: number, times: string[]) => insertChore(
      db, { familyId, name: `Chore ${times.join(" ")}`, emoji: "🐶", note: null, schedule: { kind: "daily" }, createdAt: now() }, times,
    );
    const alerts = (choreId: number) => events.filter((event) => event.choreId === choreId)
      .map((event) => `${event.kind} ${event.date} ${event.slotTime}`);
    const through = (familyId: number) =>
      db.query<{ recordedThrough: string | null }, [number]>("SELECT recordedThrough FROM family WHERE id = ?").get(familyId)!.recordedThrough;
    return { dataDir, db, nyId, events, pusher, tickAt, chore, alerts, through };
  }

  test("a New York 19:00 slot reminds at 19:00 New York time (23:00 UTC in summer) and nudges at 20:00", () => {
    // 2026-09-27 10:00 EDT (UTC-4).
    const f = twoFamilies(Date.UTC(2026, 8, 27, 14, 0));
    const choreId = f.chore(f.nyId, ["19:00"]);
    f.tickAt(Date.UTC(2026, 8, 27, 22, 59)); // 18:59 New York
    expect(f.alerts(choreId)).toEqual([]);
    f.tickAt(Date.UTC(2026, 8, 27, 23, 0)); // 19:00 New York
    expect(f.alerts(choreId)).toEqual(["reminder 2026-09-27 19:00"]);
    f.tickAt(Date.UTC(2026, 8, 28, 0, 0)); // 20:00 New York, already the 28th in UTC and in Asia
    expect(f.alerts(choreId)).toEqual(["reminder 2026-09-27 19:00", "late 2026-09-27 19:00"]);
  });

  test("a New York family's day rolls over at New York midnight", () => {
    const f = twoFamilies(Date.UTC(2026, 8, 27, 14, 0));
    f.chore(f.nyId, ["19:00"]);
    f.tickAt(Date.UTC(2026, 8, 28, 3, 59)); // 23:59 on the 27th in New York
    expect(f.through(f.nyId)).toBe("2026-09-27");
    f.tickAt(Date.UTC(2026, 8, 28, 4, 0)); // 00:00 on the 28th in New York
    expect(f.through(f.nyId)).toBe("2026-09-28");
    expect(f.db.query(`
      SELECT DISTINCT slotDay.date FROM slotDay JOIN slot ON slot.id = slotDay.slotId JOIN chore ON chore.id = slot.choreId
      WHERE chore.familyId = ? ORDER BY slotDay.date
    `).all(f.nyId)).toEqual([{ date: "2026-09-27" }, { date: "2026-09-28" }]);
  });

  test("the late nudge is skipped after 21:00 New York time", () => {
    const f = twoFamilies(Date.UTC(2026, 8, 27, 14, 0));
    const choreId = f.chore(f.nyId, ["20:00", "20:30"]);
    f.tickAt(Date.UTC(2026, 8, 28, 0, 0)); // 20:00 New York
    f.tickAt(Date.UTC(2026, 8, 28, 0, 30)); // 20:30
    f.tickAt(Date.UTC(2026, 8, 28, 1, 0)); // 21:00: the 20:00 nudge may still go
    f.tickAt(Date.UTC(2026, 8, 28, 1, 30)); // 21:30: too late for the 20:30 nudge
    expect(f.alerts(choreId)).toEqual(["reminder 2026-09-27 20:00", "reminder 2026-09-27 20:30", "late 2026-09-27 20:00"]);
  });

  test("across the end of daylight saving, a 19:00 slot still reminds at 19:00 on the wall clock", () => {
    // 2026-10-31 10:00 EDT; clocks go back at 02:00 on 1 November.
    const f = twoFamilies(Date.UTC(2026, 9, 31, 14, 0));
    const choreId = f.chore(f.nyId, ["19:00"]);
    f.tickAt(Date.UTC(2026, 9, 31, 23, 0)); // 19:00 EDT
    expect(f.alerts(choreId)).toEqual(["reminder 2026-10-31 19:00"]);
    f.events.length = 0;
    f.tickAt(Date.UTC(2026, 10, 1, 23, 0)); // 18:00 EST: a fixed UTC-4 would call this 19:00
    expect(f.alerts(choreId)).toEqual([]);
    f.tickAt(Date.UTC(2026, 10, 2, 0, 0)); // 19:00 EST
    expect(f.alerts(choreId)).toEqual(["reminder 2026-11-01 19:00"]);
  });

  test("two families in different zones each get their own today and alerts, once each", () => {
    const f = twoFamilies(Date.UTC(2026, 8, 27, 14, 0));
    const asia = f.chore(1, ["07:00"]);
    const ny = f.chore(f.nyId, ["20:00"]);
    f.tickAt(Date.UTC(2026, 8, 27, 23, 59)); // 06:59 on the 28th in Asia, 19:59 on the 27th in New York
    expect(f.events.filter((event) => event.choreId === asia || event.choreId === ny)).toEqual([]);
    // One instant: 07:00 on the 28th in Asia and 20:00 on the 27th in New York.
    f.tickAt(Date.UTC(2026, 8, 28, 0, 0));
    f.tickAt(Date.UTC(2026, 8, 28, 0, 0));
    const second = openDb(f.dataDir);
    databases.push(second);
    createReminders(second, f.pusher, () => {}).tick();
    expect(f.alerts(asia)).toEqual(["reminder 2026-09-28 07:00"]);
    expect(f.alerts(ny)).toEqual(["reminder 2026-09-27 20:00"]);
    expect(f.through(1)).toBe("2026-09-28");
    expect(f.through(f.nyId)).toBe("2026-09-27");
    f.tickAt(Date.UTC(2026, 8, 28, 1, 0));
    expect(f.alerts(asia)).toEqual(["reminder 2026-09-28 07:00", "late 2026-09-28 07:00"]);
    expect(f.alerts(ny)).toEqual(["reminder 2026-09-27 20:00", "late 2026-09-27 20:00"]);
  });

  test("a family started later gets no days from before it started, and a family ahead does not hold it back", () => {
    const f = twoFamilies(Date.UTC(2026, 8, 27, 14, 0));
    f.db.run("UPDATE family SET recordedThrough = '2026-09-20' WHERE id = 1");
    const ny = f.chore(f.nyId, ["19:00"]);
    f.tickAt(Date.UTC(2026, 8, 27, 23, 0)); // 19:00 New York, 06:00 on the 28th in Asia
    expect(f.db.query(`
      SELECT MIN(slotDay.date) AS first FROM slotDay JOIN slot ON slot.id = slotDay.slotId JOIN chore ON chore.id = slot.choreId
      WHERE chore.familyId = ?
    `).get(f.nyId)).toEqual({ first: "2026-09-27" });
    expect(f.alerts(ny)).toEqual(["reminder 2026-09-27 19:00"]);
    expect(f.through(1)).toBe("2026-09-28");
  });
});
