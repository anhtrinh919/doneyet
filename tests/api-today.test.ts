import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { insertChore, openDb } from "../src/db";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-today-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const post = (path: string, body: unknown) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const joinAs = async (name: string) => {
    const response = await post(`/api/families/${familyKey}/members`, {
      name, color: "#F4C6D3", emoji: "🌸", language: "vi",
    });
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const { member } = await response.json();
    return { member, cookie };
  };
  return { dataDir, request, joinAs };
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("GET /api/today with chores", () => {
  test("a missed non-daily turn stays overdue through its completion day, then clears on its next turn", async () => {
    setNowOverride(Date.parse("2026-09-27T06:00:00+07:00"));
    const f = fixture();
    const person = await f.joinAs("An");
    const db = openDb(f.dataDir);
    try {
      const id = insertChore(db, { familyId: 1, name: "Sheets", emoji: "🛏️", note: null, schedule: { kind: "everyN", n: 3, unit: "day", anchorDate: "2026-09-27", fromLastDone: false }, createdAt: Date.parse("2026-09-27T06:00:00+07:00") }, ["07:00", "19:00"]);
      const slots = db.query<{ id: number; time: string }, [number]>("SELECT id, time FROM slot WHERE choreId = ? ORDER BY time").all(id);
      const read = async () => (await (await f.request("/api/today", { headers: { Cookie: person.cookie } })).json()).chores.find((chore: { id: number }) => chore.id === id);
      const clock = async (date: string) => {
        expect((await f.request("/__test/now", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ now: Date.parse(`${date}T08:00:00+07:00`) }) })).status).toBe(204);
      };
      await clock("2026-09-27");
      expect((await read()).overdue).toBeNull();
      await clock("2026-09-28");
      const overdue = await read();
      expect(overdue.dueToday).toBe(false);
      expect(overdue.slots).toEqual(slots.map((slot) => ({ ...slot, mark: null })));
      expect(overdue.overdue).toEqual({ date: "2026-09-27", days: 1, slots: slots.map((slot) => ({ ...slot, mark: null })) });
      db.run("UPDATE chore SET paused = 1 WHERE id = ?", [id]);
      expect((await read()).overdue).toBeNull();
      db.run("UPDATE chore SET paused = 0 WHERE id = ?", [id]);
      const markedAt = Date.parse("2026-09-28T08:00:00+07:00");
      db.run("INSERT INTO mark(date, slotId, memberId, markedAt) VALUES ('2026-09-27', ?, ?, ?)", [slots[0].id, person.member.id, markedAt]);
      expect((await read()).overdue).toEqual({
        date: "2026-09-27",
        days: 1,
        slots: [
          { ...slots[0], mark: { memberId: person.member.id, markedAt } },
          { ...slots[1], mark: null },
        ],
      });
      await clock("2026-09-29");
      expect((await read()).overdue).toEqual({
        date: "2026-09-27",
        days: 2,
        slots: [{ ...slots[1], mark: null }],
      });
      await clock("2026-09-30");
      expect((await read()).overdue).toBeNull();
      expect((await read()).dueToday).toBe(true);
    } finally { db.close(); }
  });

  test("a slot that became due after its time is never late", async () => {
    setNowOverride(Date.parse("2026-09-27T20:00:00+07:00"));
    const f = fixture();
    const person = await f.joinAs("An");
    const db = openDb(f.dataDir);
    try {
      const id = insertChore(db, { familyId: 1, name: "Tank", emoji: "🐠", note: null, schedule: { kind: "everyN", n: 14, unit: "day", anchorDate: "2026-09-27", fromLastDone: false }, createdAt: Date.parse("2026-09-27T20:00:00+07:00") }, ["07:00", "21:00"]);
      const [, evening] = db.query<{ id: number; time: string }, [number]>("SELECT id, time FROM slot WHERE choreId = ? ORDER BY time").all(id);
      setNowOverride(Date.parse("2026-09-28T08:00:00+07:00"));
      const chore = (await (await f.request("/api/today", { headers: { Cookie: person.cookie } })).json()).chores.find((row: { id: number }) => row.id === id);
      expect(chore.overdue).toEqual({ date: "2026-09-27", days: 1, slots: [{ ...evening, mark: null }] });
    } finally {
      db.close();
    }
  });

  test("sends every live chore in Today order with today's marks, roles, and ownership", async () => {
    const { dataDir, request, joinAs } = fixture();

    const owner = await joinAs("An");
    const other = await joinAs("Bình");

    const db = openDb(dataDir);
    const gId = insertChore(db, {
      familyId: 1,
      name: "Hết pause", emoji: "🌿", note: null, schedule: { kind: "daily" }, createdAt: 1,
    }, ["06:00"]);
    const aId = insertChore(db, {
      familyId: 1,
      name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 2,
    }, ["07:00", "19:00"]);
    const bId = insertChore(db, {
      familyId: 1,
      name: "Tưới cây", emoji: "🪴", note: null,
      schedule: { kind: "everyN", n: 3, unit: "day", anchorDate: "2026-09-26", fromLastDone: false }, createdAt: 3,
    }, ["08:00"]);
    const cId = insertChore(db, {
      familyId: 1,
      name: "Đổ rác", emoji: "🗑️", note: null,
      schedule: { kind: "weekdays", weekdays: [2, 4, 7] }, createdAt: 4,
    }, ["18:00"]);
    const dId = insertChore(db, {
      familyId: 1,
      name: "Cho cá ăn", emoji: "🐠", note: null, schedule: { kind: "daily" }, createdAt: 5,
    }, ["07:30"]);
    const eId = insertChore(db, {
      familyId: 1,
      name: "Giặt chăn", emoji: "🛏️", note: null,
      schedule: { kind: "weekdays", weekdays: [6] }, createdAt: 6,
    }, ["09:00"]);
    const fId = insertChore(db, {
      familyId: 1,
      name: "F", emoji: "🌱", note: null, schedule: { kind: "daily" }, createdAt: 7,
    }, ["10:00"]);

    db.query("UPDATE family SET ownerMemberId = ? WHERE id = 1").run(owner.member.id);
    db.query("UPDATE member SET role = 'manager' WHERE id = ?").run(owner.member.id);
    db.query("UPDATE member SET removedAt = ? WHERE id = ?").run(1_000, other.member.id);

    db.query("UPDATE chore SET paused = 1, pausedUntil = '2026-09-27' WHERE id = ?").run(gId);
    db.query("UPDATE chore SET paused = 1, pausedUntil = '2026-10-05' WHERE id = ?").run(dId);
    db.query("UPDATE chore SET paused = 1, pausedUntil = NULL WHERE id = ?").run(eId);
    db.query("UPDATE chore SET deletedAt = 999 WHERE id = ?").run(fId);

    const morningSlotId = db.query<{ id: number }, [number, string]>(
      "SELECT id FROM slot WHERE choreId = ? AND time = ?",
    ).get(aId, "07:00")!.id;
    const eveningSlotId = db.query<{ id: number }, [number, string]>(
      "SELECT id FROM slot WHERE choreId = ? AND time = ?",
    ).get(aId, "19:00")!.id;

    db.query("INSERT INTO mark (date, slotId, memberId, markedAt) VALUES (?, ?, ?, ?)")
      .run("2026-09-27", morningSlotId, other.member.id, 123_456);
    db.query("INSERT INTO mark (date, slotId, memberId, markedAt) VALUES (?, ?, ?, ?)")
      .run("2026-09-26", eveningSlotId, owner.member.id, 654_321);
    db.close();

    const fixedNow = Date.parse("2026-09-27T07:12:00+07:00");
    const clock = await request("/__test/now", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ now: fixedNow }),
    });
    expect(clock.status).toBe(204);

    const response = await request("/api/today", { headers: { Cookie: owner.cookie } });
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(Object.keys(body).sort()).toEqual(
      ["now", "date", "me", "familyName", "familyKey", "timeZone", "ownerMemberId", "members", "chores"].sort(),
    );
    expect(body.now).toBe(fixedNow);
    expect(body.date).toBe("2026-09-27");
    expect(body.me).toEqual({ memberId: owner.member.id, language: "vi", alertsOn: false, role: "manager", canInviteFamily: true });
    expect(body.ownerMemberId).toBe(owner.member.id);
    expect(body.members).toEqual([
      { id: owner.member.id, name: "An", color: "#F4C6D3", emoji: "🌸", role: "manager", removed: false, alertsOff: true },
      { id: other.member.id, name: "Bình", color: "#F4C6D3", emoji: "🌸", role: "member", removed: true, alertsOff: true },
    ]);

    expect(body.chores.map((chore: { id: number }) => chore.id)).toEqual([gId, aId, bId, cId, dId, eId]);
    const byId = new Map<number, any>(body.chores.map((chore: { id: number }) => [chore.id, chore]));

    expect(byId.get(gId)).toEqual({
      id: gId, name: "Hết pause", emoji: "🌿", note: null, muted: false, createdBy: null,
      schedule: { kind: "daily" }, pause: null, dueToday: true, overdue: null, private: false, skip: null, missed: 0, allDay: false,
      slots: [{ id: expect.any(Number), time: "06:00", mark: null }],
    });
    expect(byId.get(aId)).toEqual({
      id: aId, name: "Cho chó ăn", emoji: "🐕", note: null, muted: false, createdBy: null,
      schedule: { kind: "daily" }, pause: null, dueToday: true, overdue: null, private: false, skip: null, missed: 0, allDay: false,
      slots: [
        { id: morningSlotId, time: "07:00", mark: { memberId: other.member.id, markedAt: 123_456 } },
        { id: eveningSlotId, time: "19:00", mark: null },
      ],
    });
    expect(byId.get(bId).dueToday).toBe(false);
    expect(byId.get(cId).dueToday).toBe(true);
    expect(byId.get(cId).schedule).toEqual({ kind: "weekdays", weekdays: [2, 4, 7] });
    expect(byId.get(dId).pause).toEqual({ until: "2026-10-05" });
    expect(byId.get(eId).pause).toEqual({ until: null });
    expect(byId.get(eId).dueToday).toBe(false);
  });

  test("alertsOff reflects every member's push endpoints, even after every chore is muted", async () => {
    const { dataDir, request, joinAs } = fixture();
    const an = await joinAs("An");
    const binh = await joinAs("Bình");
    const db = openDb(dataDir);
    const choreId = insertChore(db, {
      familyId: 1,
      name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1,
    }, ["07:00"]);
    db.close();

    const before = await request("/api/today", { headers: { Cookie: an.cookie } });
    expect(before.status).toBe(200);
    expect((await before.json()).members.map((member: { alertsOff: boolean }) => member.alertsOff)).toEqual([true, true]);

    const endpoint = await request("/api/devices/current/push-subscription", {
      method: "PUT", headers: { Cookie: an.cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: "https://push.example/an", keys: { p256dh: "key", auth: "secret" } }),
    });
    expect(endpoint.status).toBe(204);

    const mute = await request(`/api/members/current/muted-chores/${choreId}`, {
      method: "PUT", headers: { Cookie: an.cookie },
    });
    expect(mute.status).toBe(204);

    for (const cookie of [an.cookie, binh.cookie]) {
      const response = await request("/api/today", { headers: { Cookie: cookie } });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.members.map((member: { alertsOff: boolean }) => member.alertsOff)).toEqual([false, true]);
      expect(body.chores.map((chore: { muted: boolean }) => chore.muted)).toEqual(
        cookie === an.cookie ? [true] : [false],
      );
    }
  });
});
