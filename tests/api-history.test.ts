import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertChore, insertDevice, insertMember, openDb, updateChore } from "../src/db";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

// All dates and expected times below are literal Vietnam calendar values.
const START_AT = 1_789_491_600_000; // 2026-09-16 00:00 UTC+7
const TODAY_AT = 1_790_485_200_000; // 2026-09-27 12:00 UTC+7
const directories: string[] = [];
const databases: Database[] = [];
const servers: ReturnType<typeof startServer>[] = [];

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-history-"));
  directories.push(dataDir);
  setNowOverride(START_AT);
  runSetup(dataDir);
  setNowOverride(TODAY_AT);

  const db = openDb(dataDir);
  databases.push(db);
  const added = insertMember(db, {
    familyId: 1,
    name: "An", color: "#F4C6D3", emoji: "🌸", language: "vi",
    role: "member", removedAt: null, createdAt: TODAY_AT,
  });
  if (!added.ok) throw new Error("Could not create history test member");
  insertDevice(db, { memberId: added.member.id, deviceKey: "history-test-device", createdAt: TODAY_AT });

  const server = startServer({ dataDir, port: 0, test: true });
  servers.push(server);
  const history = (query = "", cookie: string | null = "toggle_device=history-test-device") =>
    fetch(new URL(`/api/history${query}`, server.url), {
      headers: cookie === null ? {} : { Cookie: cookie },
    });
  const chore = (name: string, time: string, emoji = "🌱", createdAt = START_AT) => {
    const id = insertChore(db, {
      familyId: 1,
      name, emoji, note: null, schedule: { kind: "daily" }, createdAt,
    }, [time]);
    const slotId = db.query<{ id: number }, [number]>("SELECT id FROM slot WHERE choreId = ?").get(id)!.id;
    return { id, slotId };
  };
  const row = (date: string, slotId: number, time: string, paused = 0, allDay = 0) =>
    db.query("INSERT INTO slotDay (date, slotId, time, paused, allDay) VALUES (?, ?, ?, ?, ?)")
      .run(date, slotId, time, paused, allDay);
  const mark = (date: string, slotId: number, markedAt: number) =>
    db.query("INSERT INTO mark (date, slotId, memberId, markedAt) VALUES (?, ?, ?, ?)")
      .run(date, slotId, added.member.id, markedAt);

  return { db, history, chore, row, mark, memberId: added.member.id };
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  while (databases.length) databases.pop()!.close();
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("GET /api/history", () => {
  test("missing before starts yesterday; seven calendar dates include empty days and the cursor is the oldest date", async () => {
    const f = fixture();
    const c = f.chore("Tưới cây", "07:00");
    for (const date of [
      "2026-09-16", "2026-09-17", "2026-09-18", "2026-09-19", "2026-09-20",
      "2026-09-21", "2026-09-22", "2026-09-24", "2026-09-25", "2026-09-26",
    ]) f.row(date, c.slotId, "07:00");

    const first = await f.history();
    expect(first.status).toBe(200);
    const page = await first.json();
    expect(page.today).toBe("2026-09-27");
    expect(page.startDate).toBe("2026-09-16");
    expect(page.chores).toEqual([{ id: c.id, name: "Tưới cây", emoji: "🌱", deleted: false }]);
    expect(page.days.map(({ date }: { date: string }) => date)).toEqual([
      "2026-09-26", "2026-09-25", "2026-09-24", "2026-09-23",
      "2026-09-22", "2026-09-21", "2026-09-20",
    ]);
    expect(page.days[3]).toEqual({ date: "2026-09-23", lines: [] });
    expect(page.nextBefore).toBe("2026-09-20");

    const second = await f.history("?before=2026-09-20");
    expect(second.status).toBe(200);
    const older = await second.json();
    expect(older.days.map(({ date }: { date: string }) => date)).toEqual([
      "2026-09-19", "2026-09-18", "2026-09-17", "2026-09-16",
    ]);
    expect(older.nextBefore).toBeNull();
  });

  test("outcomes use saved slot times; lines sort by time, Vietnamese name, then id; chips keep live and deleted order", async () => {
    const f = fixture();
    const later = f.chore("Đỏ", "08:00", "🔴");
    const earlierName = f.chore("Dừa", "08:00", "🥥");
    const paused = f.chore("Sớm", "06:00", "⏰");
    const deletedB = f.chore("Bé", "08:00", "🐻");
    const deletedA1 = f.chore("An", "08:00", "🐱");
    const deletedA2 = f.chore("An", "08:00", "🐶");
    f.db.query("UPDATE chore SET paused = 1 WHERE id = ?").run(paused.id);
    for (const c of [deletedB, deletedA1, deletedA2]) {
      f.db.query("UPDATE chore SET deletedAt = ? WHERE id = ?").run(TODAY_AT, c.id);
    }
    f.row("2026-09-26", paused.slotId, "06:00", 1);
    for (const c of [later, earlierName, deletedB, deletedA2]) {
      f.row("2026-09-26", c.slotId, "08:00");
    }
    f.row("2026-09-26", deletedA1.slotId, "08:00", 1);
    // The saved 08:00 time controls this past day after the live slot changes.
    f.db.query("UPDATE slot SET time = '10:00' WHERE id = ?").run(later.slotId);
    f.mark("2026-09-26", earlierName.slotId, 1_790_387_940_000); // 08:59 UTC+7
    f.mark("2026-09-26", later.slotId, 1_790_388_000_000); // 09:00 UTC+7
    f.mark("2026-09-26", deletedA1.slotId, 1_790_386_200_000); // 08:30 UTC+7

    const response = await f.history("?before=2026-09-27");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.chores).toEqual([
      { id: earlierName.id, name: "Dừa", emoji: "🥥", deleted: false },
      { id: later.id, name: "Đỏ", emoji: "🔴", deleted: false },
      { id: paused.id, name: "Sớm", emoji: "⏰", deleted: false },
      { id: deletedA1.id, name: "An", emoji: "🐱", deleted: true },
      { id: deletedA2.id, name: "An", emoji: "🐶", deleted: true },
      { id: deletedB.id, name: "Bé", emoji: "🐻", deleted: true },
    ]);
    expect(body.days[0]).toEqual({
      date: "2026-09-26",
      lines: [
        { slotId: paused.slotId, choreId: paused.id, time: "06:00", outcome: { kind: "paused" } },
        { slotId: deletedA1.slotId, choreId: deletedA1.id, time: "08:00", outcome: {
          kind: "done", memberId: f.memberId, markedAt: 1_790_386_200_000,
        } },
        { slotId: deletedA2.slotId, choreId: deletedA2.id, time: "08:00", outcome: { kind: "notDone" } },
        { slotId: deletedB.slotId, choreId: deletedB.id, time: "08:00", outcome: { kind: "notDone" } },
        { slotId: earlierName.slotId, choreId: earlierName.id, time: "08:00", outcome: {
          kind: "done", memberId: f.memberId, markedAt: 1_790_387_940_000,
        } },
        { slotId: later.slotId, choreId: later.id, time: "08:00", outcome: {
          kind: "done", memberId: f.memberId, markedAt: 1_790_388_000_000,
        } },
      ],
    });
  });

  test("a chore filter skips dates without its rows and pages after seven matching dates", async () => {
    const f = fixture();
    const selected = f.chore("Cho cá ăn", "09:00");
    const other = f.chore("Quét nhà", "10:00");
    for (const date of [
      "2026-09-16", "2026-09-17", "2026-09-19", "2026-09-20",
      "2026-09-22", "2026-09-23", "2026-09-25", "2026-09-26",
    ]) f.row(date, selected.slotId, "09:00");
    f.row("2026-09-24", other.slotId, "10:00");
    f.row("2026-09-21", other.slotId, "10:00");

    const first = await f.history(`?choreId=${selected.id}`);
    expect(first.status).toBe(200);
    const page = await first.json();
    expect(page.days.map(({ date }: { date: string }) => date)).toEqual([
      "2026-09-26", "2026-09-25", "2026-09-23", "2026-09-22",
      "2026-09-20", "2026-09-19", "2026-09-17",
    ]);
    expect(page.days[0].lines).toEqual([
      { slotId: selected.slotId, choreId: selected.id, time: "09:00", outcome: { kind: "notDone" } },
    ]);
    expect(page.nextBefore).toBe("2026-09-17");

    const second = await f.history(`?choreId=${selected.id}&before=2026-09-17`);
    expect(second.status).toBe(200);
    const older = await second.json();
    expect(older.days.map(({ date }: { date: string }) => date)).toEqual(["2026-09-16"]);
    expect(older.nextBefore).toBeNull();
  });

  test("an all-day chore's line has no time and comes first", async () => {
    const f = fixture();
    const timed = f.chore("Cho ăn", "07:00");
    const id = insertChore(f.db, {
      familyId: 1,
      name: "Lau nhà", emoji: "🧹", note: null, schedule: { kind: "weekdays", weekdays: [7] }, createdAt: START_AT,
    }, []);
    const slotId = f.db.query<{ id: number }, [number]>("SELECT id FROM slot WHERE choreId = ?").get(id)!.id;
    f.row("2026-09-20", timed.slotId, "07:00");
    f.row("2026-09-20", slotId, "08:00", 0, 1);

    const page = await (await f.history("?before=2026-09-21")).json();
    expect(page.days[0]).toEqual({ date: "2026-09-20", lines: [
      { slotId, choreId: id, time: null, outcome: { kind: "notDone" } },
      { slotId: timed.slotId, choreId: timed.id, time: "07:00", outcome: { kind: "notDone" } },
    ] });
  });

  test("past lines keep the times they had when a chore switches to or from all day", async () => {
    const f = fixture();
    const weekly = (name: string, times: string[]) => {
      const id = insertChore(f.db, {
        familyId: 1,
        name, emoji: "🧹", note: null, schedule: { kind: "weekdays", weekdays: [7] }, createdAt: START_AT,
      }, times);
      const slots = f.db.query<{ id: number; time: string }, [number]>("SELECT id, time FROM slot WHERE choreId = ? ORDER BY time").all(id);
      return { id, slots };
    };
    const twice = weekly("Lau nhà", ["07:00", "19:00"]);
    const allDay = weekly("Tưới cây", []);
    for (const slot of twice.slots) f.row("2026-09-20", slot.id, slot.time);
    f.row("2026-09-20", allDay.slots[0]!.id, "08:00", 0, 1);

    expect(updateChore(f.db, twice.id, { slots: [] }, "2026-09-27", TODAY_AT).ok).toBe(true);
    expect(updateChore(f.db, allDay.id, { slots: [{ time: "09:00" }] }, "2026-09-27", TODAY_AT).ok).toBe(true);

    const page = await (await f.history("?before=2026-09-21")).json();
    expect(page.days[0].lines.map(({ time }: { time: string | null }) => time)).toEqual([null, "07:00", "19:00"]);
  });

  test("a deleted chore remains filterable; a chore created today has no history", async () => {
    const f = fixture();
    const deleted = f.chore("Cũ", "07:00");
    const newToday = f.chore("Mới", "08:00", "🌱", TODAY_AT);
    f.db.query("UPDATE chore SET deletedAt = ? WHERE id = ?").run(TODAY_AT, deleted.id);
    f.row("2026-09-20", deleted.slotId, "07:00");

    const oldResponse = await f.history(`?choreId=${deleted.id}`);
    expect(oldResponse.status).toBe(200);
    const old = await oldResponse.json();
    expect(old.days).toEqual([{ date: "2026-09-20", lines: [
      { slotId: deleted.slotId, choreId: deleted.id, time: "07:00", outcome: { kind: "notDone" } },
    ] }]);
    expect(old.nextBefore).toBeNull();
    expect(old.chores).toEqual([{ id: deleted.id, name: "Cũ", emoji: "🌱", deleted: true }]);

    const freshResponse = await f.history(`?choreId=${newToday.id}`);
    expect(freshResponse.status).toBe(200);
    const fresh = await freshResponse.json();
    expect(fresh.days).toEqual([]);
    expect(fresh.nextBefore).toBeNull();
  });

  test("invalid, impossible, and future before dates identify the before field", async () => {
    const f = fixture();
    for (const before of ["abc", "2026-02-30", "2026-09-28"]) {
      const response = await f.history(`?before=${before}`);
      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: { code: "DATE_INVALID", field: "before" } });
    }
  });

  test("an invalid or never-used chore id identifies the choreId field", async () => {
    const f = fixture();
    for (const choreId of ["abc", "999999"]) {
      const response = await f.history(`?choreId=${choreId}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: { code: "CHORE_NOT_FOUND", field: "choreId" } });
    }
  });

  test("before at or before the family's start date returns no days", async () => {
    const f = fixture();
    const c = f.chore("Tưới cây", "07:00");
    f.row("2026-09-16", c.slotId, "07:00");
    for (const before of ["2026-09-16", "2026-09-15"]) {
      const response = await f.history(`?before=${before}`);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.days).toEqual([]);
      expect(body.nextBefore).toBeNull();
    }
  });

  test("a family started today has an empty first page", async () => {
    const f = fixture();
    f.db.query("UPDATE family SET createdAt = ? WHERE id = 1").run(TODAY_AT);
    const response = await f.history();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.today).toBe("2026-09-27");
    expect(body.startDate).toBe("2026-09-27");
    expect(body.days).toEqual([]);
    expect(body.nextBefore).toBeNull();
  });

  test("a request without a joined device returns NO_ACCESS", async () => {
    const f = fixture();
    const response = await f.history("", null);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: "NO_ACCESS", field: null } });
  });
});
