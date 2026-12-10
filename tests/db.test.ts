import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";

import {
  clearDevicePush,
  createFamily,
  dbPath,
  deleteMark,
  getDeviceByKey,
  getFamily,
  getMark,
  getMember,
  insertChore,
  insertDevice,
  insertMark,
  insertMember,
  listMembers,
  openDb,
  overdueDate,
  pushTargets,
  setDevicePush,
  updateMember,
} from "../src/db";

const temporaryDirectories: string[] = [];
const databases: Database[] = [];

function testDb(): { db: Database; directory: string } {
  const directory = mkdtempSync(join(tmpdir(), "toggle-db-"));
  temporaryDirectories.push(directory);
  const db = openDb(directory);
  databases.push(db);
  return { db, directory };
}

function addMember(
  db: Database,
  name: string,
  createdAt: number,
  language: "en" | "vi" = "en",
) {
  // A member belongs to a family, so the first one brings the family row.
  createFamily(db, { familyKey: "family-key", vapidPublicKey: "p", vapidPrivateKey: "q", createdAt: 1, name: "Smiths", timeZone: "Asia/Ho_Chi_Minh" });
  const result = insertMember(db, {
    familyId: 1,
    name,
    color: "#F4C6D3",
    emoji: "🌸",
    language,
    createdAt,
  });
  if (!result.ok) throw new Error(`Could not add ${name}`);
  return result.member;
}

afterEach(() => {
  while (databases.length > 0) databases.pop()!.close();
  while (temporaryDirectories.length > 0) {
    rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

describe("database", () => {
  test("opens the documented path with required pragmas and an idempotent schema", () => {
    const { db, directory } = testDb();

    expect(dbPath(directory)).toBe(join(directory, "toggle.sqlite"));
    expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
    expect(db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
    expect(db.query<{ timeout: number }, []>("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
    expect(() => openDb(directory).close()).not.toThrow();
  });

  test("stores and reads the single family row afresh", () => {
    const { db } = testDb();
    expect(getFamily(db, 1)).toBeNull();

    createFamily(db, {
      familyKey: "family-key",
      vapidPublicKey: "public-key",
      vapidPrivateKey: "private-key",
      createdAt: 1234,
      name: "Smiths",
      timeZone: "America/New_York",
    });

    expect(getFamily(db, 1)).toEqual({
      id: 1,
      familyKey: "family-key",
      vapidPublicKey: "public-key",
      vapidPrivateKey: "private-key",
      ownerMemberId: null,
      createdAt: 1234,
      recordedThrough: null,
      name: "Smiths",
      timeZone: "America/New_York",
    });
  });

  test("orders members and detects Unicode lowercase name clashes", () => {
    const { db } = testDb();
    const later = addMember(db, "Ánh", 200);
    const first = addMember(db, "Đan", 100, "vi");
    const sameKey = insertMember(db, {
      familyId: 1,
      name: "đan",
      color: "#FBD9A8",
      emoji: "🐻",
      language: "en",
      createdAt: 300,
    });
    const unaccented = addMember(db, "Anh", 200);

    expect(sameKey).toEqual({ ok: false, reason: "NAME_TAKEN" });
    expect(listMembers(db, 1).map(({ id }) => id)).toEqual([first.id, later.id, unaccented.id]);
    expect(getMember(db, first.id)).toEqual(first);
    expect(getMember(db, 999_999)).toBeNull();
  });

  test("updates selected member fields and reports a taken name", () => {
    const { db } = testDb();
    const first = addMember(db, "An", 100);
    addMember(db, "Binh", 200);

    expect(updateMember(db, first.id, { color: "#BFD7F2", language: "vi" })).toEqual({
      ok: true,
      member: { ...first, color: "#BFD7F2", language: "vi" },
    });
    expect(updateMember(db, first.id, { name: "BINH" })).toEqual({
      ok: false,
      reason: "NAME_TAKEN",
    });
  });

  test("derives name keys when a member is renamed", () => {
    const { db } = testDb();
    const member = addMember(db, "An", 100);

    expect(updateMember(db, member.id, { name: "Binh" })).toEqual({
      ok: true,
      member: { ...member, name: "Binh", nameKey: "binh" },
    });
    expect(insertMember(db, {
      familyId: 1,
      name: "binh",
      color: "#FBD9A8",
      emoji: "🐻",
      language: "vi",
      createdAt: 200,
    })).toEqual({ ok: false, reason: "NAME_TAKEN" });
  });

  test("ignores unknown update keys and cannot rewrite the member id", () => {
    const { db } = testDb();
    const member = addMember(db, "An", 100);

    expect(updateMember(db, member.id, {
      id: 99,
      "x = 1, name": "y",
      color: "#F4C6D3",
    } as any)).toEqual({ ok: true, member });
    expect(getMember(db, member.id)).toEqual(member);
    expect(getMember(db, 99)).toBeNull();
  });

  test("moves a shared push endpoint and filters every device of the excluded member", () => {
    const { db } = testDb();
    const first = addMember(db, "An", 100, "en");
    const second = addMember(db, "Binh", 200, "vi");
    const firstPhone = insertDevice(db, { memberId: first.id, deviceKey: "first-phone", createdAt: 300 });
    const firstTablet = insertDevice(db, { memberId: first.id, deviceKey: "first-tablet", createdAt: 301 });
    const secondPhone = insertDevice(db, { memberId: second.id, deviceKey: "second-phone", createdAt: 302 });

    setDevicePush(db, firstPhone.id, { endpoint: "https://push.example/shared", p256dh: "p1", auth: "a1" });
    setDevicePush(db, firstTablet.id, { endpoint: "https://push.example/other", p256dh: "p2", auth: "a2" });
    setDevicePush(db, secondPhone.id, { endpoint: "https://push.example/shared", p256dh: "p3", auth: "a3" });
    const choreId = insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);

    expect(getDeviceByKey(db, "first-phone")).toEqual({ ...firstPhone, familyId: 1, timeZone: "Asia/Ho_Chi_Minh", pushEndpoint: null, pushP256dh: null, pushAuth: null });
    expect(getDeviceByKey(db, "second-phone")).toEqual({
      ...secondPhone,
      familyId: 1,
      timeZone: "Asia/Ho_Chi_Minh",
      pushEndpoint: "https://push.example/shared",
      pushP256dh: "p3",
      pushAuth: "a3",
    });
    expect(pushTargets(db, first.id, choreId)).toEqual([
      {
        ...secondPhone,
        pushEndpoint: "https://push.example/shared",
        pushP256dh: "p3",
        pushAuth: "a3",
        language: "vi",
        vapidPublicKey: "p",
        vapidPrivateKey: "q",
        timeZone: "Asia/Ho_Chi_Minh",
      },
    ]);

    clearDevicePush(db, secondPhone.id);
    expect(pushTargets(db, first.id, choreId)).toEqual([]);
  });

  test("rolls back an endpoint move when the target device does not exist", () => {
    const { db } = testDb();
    const member = addMember(db, "An", 100);
    const device = insertDevice(db, { memberId: member.id, deviceKey: "phone", createdAt: 200 });
    const subscription = { endpoint: "https://push.example/shared", p256dh: "key", auth: "secret" };
    setDevicePush(db, device.id, subscription);

    expect(() => setDevicePush(db, 999_999, subscription)).toThrow();
    expect(getDeviceByKey(db, device.deviceKey)).toEqual({
      ...device,
      familyId: 1,
      timeZone: "Asia/Ho_Chi_Minh",
      pushEndpoint: subscription.endpoint,
      pushP256dh: subscription.p256dh,
      pushAuth: subscription.auth,
    });
  });

  test("does not clear a newer subscription when the expired endpoint is stale", () => {
    const { db } = testDb();
    const member = addMember(db, "An", 100);
    const device = insertDevice(db, { memberId: member.id, deviceKey: "phone", createdAt: 200 });
    const current = { endpoint: "https://push.example/current", p256dh: "key", auth: "secret" };
    setDevicePush(db, device.id, current);

    clearDevicePush(db, device.id, "https://push.example/stale");

    expect(getDeviceByKey(db, device.deviceKey)).toEqual({
      ...device,
      familyId: 1,
      timeZone: "Asia/Ho_Chi_Minh",
      pushEndpoint: current.endpoint,
      pushP256dh: current.p256dh,
      pushAuth: current.auth,
    });
  });

  test("returns the winning mark and only deletes it for its member", () => {
    const { db } = testDb();
    const first = addMember(db, "An", 100);
    const second = addMember(db, "Binh", 200);
    insertChore(db, {
      familyId: 1,
      name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1,
    }, ["07:00"]);
    const facts = { choreId: 1, choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00" };
    const winner = { date: "2026-09-27", slotId: 1, memberId: first.id, markedAt: 500 };

    expect(insertMark(db, winner)).toEqual({ ok: true, mark: winner, ...facts });
    expect(insertMark(db, { ...winner, memberId: second.id, markedAt: 600 })).toEqual({
      ok: false,
      existing: winner,
    });
    expect(insertMark(db, { ...winner, slotId: 999 })).toEqual({ ok: false, code: "SLOT_NOT_FOUND" });
    expect(getMark(db, winner.date, winner.slotId)).toEqual(winner);
    expect(deleteMark(db, winner.date, winner.slotId, second.id)).toBeNull();
    expect(getMark(db, winner.date, winner.slotId)).toEqual(winner);
    expect(deleteMark(db, winner.date, winner.slotId, first.id)).toEqual({ ...winner, ...facts });
    expect(deleteMark(db, winner.date, winner.slotId, first.id)).toBeNull();
  });

  test("marks an overdue turn after a later temporary pause expires", () => {
    const { db } = testDb();
    const member = addMember(db, "An", 100);
    db.run(`
      INSERT INTO chore (name, emoji, scheduleKind, weekdays, paused, pausedUntil, createdAt, familyId)
      VALUES ('Sheets', '🛏️', 'weekdays', 64, 1, '2026-09-28', 1, 1)
    `);
    db.run("INSERT INTO slot (choreId, time) VALUES (1, '07:00')");
    db.run(`
      INSERT INTO slotDay (date, slotId, time, paused, reminder, late)
      VALUES ('2026-09-27', 1, '07:00', 0, 'sent', 'skipped')
    `);
    const markedAt = Date.parse("2026-09-28T08:15:00+07:00");

    expect(overdueDate(db, 1, "2026-09-28")).toBe("2026-09-27");
    expect(insertMark(db, { date: "2026-09-27", slotId: 1, memberId: member.id, markedAt })).toMatchObject({
      ok: true,
      mark: { date: "2026-09-27", slotId: 1, memberId: member.id, markedAt },
    });
  });

  test("overdueDate uses the latest chore turn and rejects ineligible slots or schedules", () => {
    const { db } = testDb();
    db.run(`
      INSERT INTO chore (name, emoji, scheduleKind, weekdays, createdAt)
      VALUES ('Sheets', '🛏️', 'weekdays', 64, 1)
    `);
    db.run("INSERT INTO slot (choreId, time) VALUES (1, '07:00'), (1, '19:00')");
    db.run(`
      INSERT INTO slotDay (date, slotId, time, paused, reminder, late) VALUES
        ('2026-09-27', 1, '07:00', 0, 'sent', 'skipped'),
        ('2026-09-27', 2, '19:00', 0, 'sent', 'skipped'),
        ('2026-10-04', 2, '19:00', 0, 'sent', 'skipped')
    `);

    expect(overdueDate(db, 1, "2026-10-05")).toBeNull();
    expect(overdueDate(db, 2, "2026-10-05")).toBe("2026-10-04");
    db.run("UPDATE slotDay SET paused = 1 WHERE date = '2026-10-04' AND slotId = 2");
    expect(overdueDate(db, 2, "2026-10-05")).toBeNull();
    db.run("UPDATE slotDay SET paused = 0 WHERE date = '2026-10-04' AND slotId = 2");
    db.run("UPDATE chore SET weekdays = 32");
    expect(overdueDate(db, 2, "2026-10-05")).toBeNull();
    db.run("UPDATE chore SET weekdays = 1");
    expect(overdueDate(db, 2, "2026-10-05")).toBeNull();
    db.run("UPDATE chore SET weekdays = 64, paused = 1, pausedUntil = '2026-10-06'");
    expect(overdueDate(db, 2, "2026-10-05")).toBeNull();
    db.run("UPDATE chore SET paused = 0, pausedUntil = NULL");
    db.run("UPDATE slot SET removedAt = 1 WHERE id = 2");
    expect(overdueDate(db, 2, "2026-10-05")).toBeNull();
  });
});
