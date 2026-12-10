import { afterEach, describe, expect, mock, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertChore, openDb } from "../src/db";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

// 27 September 2026, 07:12 in Vietnam. Expected dates are deliberately literal.
const FIXED_NOW = Date.UTC(2026, 8, 27, 0, 12);
const TODAY = "2026-09-27";
const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
type Identity = { memberId: number; cookie: string };
type PublicMark = { memberId: number; markedAt: number };
// Slot ids, in insert order. 27 September 2026 is a Sunday (ISO day 7).
const MORNING = 1;
const EVENING = 2;
const MONDAY_ONLY = 3;
const PAUSED = 4;
const DELETED = 5;
const REMOVED = 6;
const DOG = { choreId: 1, choreName: "Cho chó ăn", choreEmoji: "🐕" };

function seedChores(dataDir: string) {
  const db = openDb(dataDir);
  try {
    const chore = (name: string, schedule: Parameters<typeof insertChore>[1]["schedule"], times: string[]) =>
      insertChore(db, { familyId: 1, name, emoji: "🐕", note: null, schedule, createdAt: 1 }, times);
    chore("Cho chó ăn", { kind: "daily" }, ["07:00", "19:00"]);
    chore("Đổ rác", { kind: "weekdays", weekdays: [1] }, ["18:00"]);
    const paused = chore("Tưới cây", { kind: "daily" }, ["08:00"]);
    const deleted = chore("Cho cá ăn", { kind: "daily" }, ["09:00"]);
    chore("Quét nhà", { kind: "daily" }, ["10:00", "11:00"]);
    db.run("UPDATE chore SET paused = 1 WHERE id = ?", [paused]);
    db.run("UPDATE chore SET deletedAt = 1 WHERE id = ?", [deleted]);
    db.run("UPDATE slot SET removedAt = 1 WHERE id = ?", [REMOVED]);
    const ids = db.query<{ id: number }, []>("SELECT id FROM slot ORDER BY id").all().map(({ id }) => id);
    expect(ids).toEqual([MORNING, EVENING, MONDAY_ONLY, PAUSED, DELETED, REMOVED, 7]);
  } finally { db.close(); }
}

function fixture(onChange: () => void | Promise<void> = () => {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-marks-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  seedChores(dataDir);
  const options = { dataDir, port: 0, test: true, onChange };
  const server = startServer(options);
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const post = (path: string, body: unknown) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  async function identity(response: Response): Promise<Identity> {
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toMatch(/^toggle_device=[A-Za-z0-9_-]{43}$/);
    const { member } = await response.json();
    return { memberId: member.id, cookie: cookie! };
  }
  const add = async (name: string) => identity(await post(`/api/families/${familyKey}/members`, {
    name, color: "#F4C6D3", emoji: "🌸", language: "vi",
  }));
  const secondDevice = async (memberId: number) => identity(await post(
    `/api/families/${familyKey}/devices`, { memberId },
  ));
  async function clock(timestamp: number) {
    const response = await request("/__test/now", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ now: timestamp }),
    });
    expect(response.status).toBe(204);
  }
  const mark = (method: "PUT" | "DELETE", cookie?: string, date = TODAY, slot: number | string = MORNING) => request(
    `/api/marks/${date}/${slot}`, { method, headers: cookie ? { Cookie: cookie } : {} },
  );
  async function today(cookie: string) {
    const response = await request("/api/today", { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    return response.json();
  }
  async function slotMarks(cookie: string): Promise<Record<number, PublicMark | null>> {
    const body = await today(cookie);
    const marks: Record<number, PublicMark | null> = {};
    for (const chore of body.chores) for (const slot of chore.slots) {
      marks[slot.id] = slot.mark === null
        ? null
        : { memberId: slot.mark.memberId, markedAt: slot.mark.markedAt };
    }
    return marks;
  }
  function rows() {
    const db = new Database(join(dataDir, "toggle.sqlite"), { readonly: true });
    try {
      return db.query("SELECT date, slotId, memberId, markedAt FROM mark ORDER BY date, slotId").all();
    } finally { db.close(); }
  }
  function sql(statement: string) {
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try { db.run(statement); } finally { db.close(); }
  }
  function morningSlotDays() {
    const db = new Database(join(dataDir, "toggle.sqlite"), { readonly: true });
    try {
      return db.query("SELECT date, slotId, time, paused, reminder, late FROM slotDay WHERE date = '2026-09-27' AND slotId = 1").all();
    } finally { db.close(); }
  }
  return { server, add, secondDevice, clock, mark, request, today, slotMarks, rows, sql, morningSlotDays };
}

async function waitUntil(condition: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error("Condition was not met in time");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

async function error(response: Response, status: number, code: string, field: string | null, mark?: PublicMark) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  if (mark) expect(await response.json()).toMatchObject({ error: { code, field }, mark });
  else expect(await response.json()).toEqual({ error: { code, field } });
}

async function saved(response: Response, status: number, mark: PublicMark) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toMatchObject({ mark });
}

async function empty(response: Response) {
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("marks API", () => {
  test("marks the current overdue turn on its original date, records the real completion time, and permits same-day undo", async () => {
    setNowOverride(Date.parse("2026-09-27T06:00:00+07:00"));
    const f = fixture();
    const owner = await f.add("An");
    f.sql("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = 1");
    await f.clock(Date.parse("2026-09-27T07:00:00+07:00"));
    const completedAt = Date.parse("2026-09-28T08:15:00+07:00");
    await f.clock(completedAt);
    await saved(await f.mark("PUT", owner.cookie), 201, { memberId: owner.memberId, markedAt: completedAt });
    const history = await f.request("/api/history", { headers: { Cookie: owner.cookie } });
    expect(history.status).toBe(200);
    const body = await history.json();
    expect(body.days.find((day: { date: string }) => day.date === TODAY).lines.find((line: { slotId: number }) => line.slotId === MORNING).outcome).toEqual({ kind: "done", memberId: owner.memberId, markedAt: completedAt });
    await empty(await f.mark("DELETE", owner.cookie));
    expect(f.rows()).toEqual([]);
    await saved(await f.mark("PUT", owner.cookie), 201, { memberId: owner.memberId, markedAt: completedAt });
    await f.clock(Date.parse("2026-09-29T08:15:00+07:00"));
    await error(await f.mark("DELETE", owner.cookie), 409, "DAY_OVER", "date");
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, memberId: owner.memberId, markedAt: completedAt }]);
  });

  test("an older weekly turn and yesterday's daily slot cannot be marked", async () => {
    setNowOverride(Date.parse("2026-09-27T06:00:00+07:00"));
    const f = fixture();
    const owner = await f.add("An");
    f.sql("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = 1");
    await f.clock(Date.parse("2026-10-05T08:15:00+07:00"));
    await error(await f.mark("PUT", owner.cookie, "2026-09-27"), 409, "DAY_OVER", "date");
    await error(await f.mark("PUT", owner.cookie, "2026-10-04", 7), 409, "DAY_OVER", "date");
    expect(f.rows()).toEqual([]);
  });

  const done = (slotId: number, mark: PublicMark, slotTime: string) =>
    ({ kind: "done", date: TODAY, slotId, ...mark, ...DOG, slotTime });
  const undone = (slotId: number, mark: PublicMark, slotTime: string) =>
    ({ kind: "undone", date: TODAY, slotId, ...mark, ...DOG, slotTime });

  test("marks never include a late flag in replies, conflicts, or Today", async () => {
    setNowOverride(Date.parse("2026-09-27T07:58:00+07:00"));
    const f = fixture();
    const an = await f.add("An");
    const binh = await f.add("Bình");

    const before = Date.parse("2026-09-27T07:59:00+07:00");
    await f.clock(before);
    const early = await f.mark("PUT", an.cookie);
    expect(early.status).toBe(201);
    expect(await early.json()).toEqual({ mark: { memberId: an.memberId, markedAt: before } });
    const earlyToday = await f.today(binh.cookie);
    expect(earlyToday.chores[0].slots[0].mark).toEqual({ memberId: an.memberId, markedAt: before });

    await f.clock(Date.parse("2026-09-27T08:00:00+07:00"));
    const earlyConflict = await f.mark("PUT", binh.cookie);
    expect(earlyConflict.status).toBe(409);
    expect(await earlyConflict.json()).toEqual({
      error: { code: "ALREADY_MARKED", field: "slotId" },
      mark: { memberId: an.memberId, markedAt: before },
    });
    const earlyForbidden = await f.mark("DELETE", binh.cookie);
    expect(earlyForbidden.status).toBe(403);
    expect(await earlyForbidden.json()).toEqual({
      error: { code: "NOT_YOUR_MARK", field: "slotId" },
      mark: { memberId: an.memberId, markedAt: before },
    });
    await empty(await f.mark("DELETE", an.cookie));

    const boundary = Date.parse("2026-09-27T08:00:00+07:00");
    const exact = await f.mark("PUT", an.cookie);
    expect(exact.status).toBe(201);
    expect(await exact.json()).toEqual({ mark: { memberId: an.memberId, markedAt: boundary } });
    const exactToday = await f.today(an.cookie);
    expect(exactToday.chores[0].slots[0].mark).toEqual({ memberId: an.memberId, markedAt: boundary });
    const exactConflict = await f.mark("PUT", binh.cookie);
    expect(exactConflict.status).toBe(409);
    expect(await exactConflict.json()).toEqual({
      error: { code: "ALREADY_MARKED", field: "slotId" },
      mark: { memberId: an.memberId, markedAt: boundary },
    });
    const exactForbidden = await f.mark("DELETE", binh.cookie);
    expect(exactForbidden.status).toBe(403);
    expect(await exactForbidden.json()).toEqual({
      error: { code: "NOT_YOUR_MARK", field: "slotId" },
      mark: { memberId: an.memberId, markedAt: boundary },
    });
    await empty(await f.mark("DELETE", an.cookie));

    const later = Date.parse("2026-09-27T08:15:00+07:00");
    await f.clock(later);
    const late = await f.mark("PUT", an.cookie);
    expect(late.status).toBe(201);
    expect(await late.json()).toEqual({ mark: { memberId: an.memberId, markedAt: later } });
    const lateToday = await f.today(binh.cookie);
    expect(lateToday.chores[0].slots[0].mark).toEqual({ memberId: an.memberId, markedAt: later });
  });

  test("mark replies stay the same with a recorded time or no day record", async () => {
    setNowOverride(Date.parse("2026-09-27T08:15:00+07:00"));
    const f = fixture();
    const an = await f.add("An");

    f.sql("UPDATE slotDay SET time = '08:00' WHERE date = '2026-09-27' AND slotId = 1");
    const recorded = await f.mark("PUT", an.cookie);
    expect(recorded.status).toBe(201);
    expect(await recorded.json()).toEqual({
      mark: { memberId: an.memberId, markedAt: Date.parse("2026-09-27T08:15:00+07:00") },
    });
    await empty(await f.mark("DELETE", an.cookie));

    f.sql("DELETE FROM slotDay WHERE date = '2026-09-27' AND slotId = 1");
    const fallback = await f.mark("PUT", an.cookie);
    expect(fallback.status).toBe(201);
    expect(await fallback.json()).toEqual({
      mark: { memberId: an.memberId, markedAt: Date.parse("2026-09-27T08:15:00+07:00") },
    });
  });

  test("a 07:05 Vietnam mark preserves today's row when its daily chore is deleted", async () => {
    setNowOverride(Date.parse("2026-09-27T06:59:00+07:00"));
    const f = fixture();
    const owner = await f.add("An");
    f.sql("UPDATE member SET role = 'manager'");
    await f.clock(Date.parse("2026-09-27T07:00:00+07:00"));
    setNowOverride(Date.parse("2026-09-27T07:05:00+07:00"));
    expect((await f.mark("PUT", owner.cookie)).status).toBe(201);
    setNowOverride(Date.parse("2026-09-27T07:06:00+07:00"));
    expect((await f.request("/api/chores/1", { method: "DELETE", headers: { Cookie: owner.cookie } })).status).toBe(204);
    expect(f.morningSlotDays()).toEqual([
      { date: "2026-09-27", slotId: 1, time: "07:00", paused: 0, reminder: "sent", late: null },
    ]);
    f.server.reminders.tick();
    expect(f.morningSlotDays()).toEqual([
      { date: "2026-09-27", slotId: 1, time: "07:00", paused: 0, reminder: "sent", late: null },
    ]);
  });

  test("undoing a 07:05 Vietnam mark after deleting its daily chore removes today's row", async () => {
    setNowOverride(Date.parse("2026-09-27T06:59:00+07:00"));
    const f = fixture();
    const owner = await f.add("An");
    f.sql("UPDATE member SET role = 'manager'");
    await f.clock(Date.parse("2026-09-27T07:00:00+07:00"));
    setNowOverride(Date.parse("2026-09-27T07:05:00+07:00"));
    expect((await f.mark("PUT", owner.cookie)).status).toBe(201);
    setNowOverride(Date.parse("2026-09-27T07:06:00+07:00"));
    expect((await f.request("/api/chores/1", { method: "DELETE", headers: { Cookie: owner.cookie } })).status).toBe(204);
    expect(f.morningSlotDays()).toEqual([
      { date: "2026-09-27", slotId: 1, time: "07:00", paused: 0, reminder: "sent", late: null },
    ]);
    setNowOverride(Date.parse("2026-09-27T07:07:00+07:00"));
    expect((await f.mark("DELETE", owner.cookie)).status).toBe(204);
    expect(f.rows()).toEqual([]);
    expect(f.morningSlotDays()).toEqual([]);
    f.server.reminders.tick();
    expect(f.morningSlotDays()).toEqual([]);
  });

  test("creates one mark and preserves its time on retries from either device of the same member", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    const otherDevice = await f.secondDevice(owner.memberId);
    expect(otherDevice.cookie).not.toBe(owner.cookie);
    expect(onChange).not.toHaveBeenCalled();
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };

    await saved(await f.mark("PUT", owner.cookie), 201, expected);
    await waitUntil(() => onChange.mock.calls.length === 1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "done", date: "2026-09-27", slotId: 1, choreId: 1, memberId: owner.memberId, markedAt: FIXED_NOW,
      choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
    });
    await f.clock(FIXED_NOW + 60_000);
    await saved(await f.mark("PUT", owner.cookie), 200, expected);
    await saved(await f.mark("PUT", otherDevice.cookie), 200, expected);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
    const marks = await f.slotMarks(owner.cookie);
    expect(marks[MORNING]).toEqual(expected);
    expect(marks[EVENING]).toBeNull();
  });

  test("returns the original winning mark when another member tries to mark it", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    const other = await f.add("Bình");
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };
    await saved(await f.mark("PUT", owner.cookie), 201, expected);
    await waitUntil(() => onChange.mock.calls.length === 1);
    await f.clock(FIXED_NOW + 60_000);
    await error(await f.mark("PUT", other.cookie), 409, "ALREADY_MARKED", "slotId", expected);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
  });

  test("refuses a removed slot, a deleted or paused chore, and a chore not due today", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    onChange.mockClear();
    await error(await f.mark("PUT", owner.cookie, TODAY, MONDAY_ONLY), 409, "NOT_DUE_TODAY", "slotId");
    await error(await f.mark("PUT", owner.cookie, TODAY, PAUSED), 409, "CHORE_PAUSED", "slotId");
    await error(await f.mark("PUT", owner.cookie, TODAY, DELETED), 409, "CHORE_DELETED", "slotId");
    await error(await f.mark("PUT", owner.cookie, TODAY, REMOVED), 409, "SLOT_REMOVED", "slotId");
    // Undo only fixes one's own tap: it never checks these, and here finds nothing.
    for (const slot of [MONDAY_ONLY, PAUSED, DELETED, REMOVED]) {
      await empty(await f.mark("DELETE", owner.cookie, TODAY, slot));
    }
    expect(f.rows()).toEqual([]);
    expect(onChange).not.toHaveBeenCalled();
  });

  test("a paused chore's slot can still be undone by its marker", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };
    await saved(await f.mark("PUT", owner.cookie, TODAY, EVENING), 201, expected);
    await waitUntil(() => onChange.mock.calls.length === 1);
    f.sql("UPDATE chore SET paused = 1 WHERE id = (SELECT choreId FROM slot WHERE id = 2)");
    await empty(await f.mark("DELETE", owner.cookie, TODAY, EVENING));
    await waitUntil(() => onChange.mock.calls.length === 2);
    expect(onChange).toHaveBeenLastCalledWith(undone(EVENING, expected, "19:00"));
    expect(f.rows()).toEqual([]);
  });

  test("two members marking the same slot at once: one 201, one 409, one row", async () => {
    const f = fixture();
    await f.clock(FIXED_NOW);
    const members = [await f.add("An"), await f.add("Bình")];
    const responses = await Promise.all(members.map((member) => f.mark("PUT", member.cookie, TODAY, EVENING)));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const winner = members[responses.findIndex((response) => response.status === 201)]!;
    const expected = { memberId: winner.memberId, markedAt: FIXED_NOW };
    for (const response of responses) {
      if (response.status === 201) await saved(response, 201, expected);
      else await error(response, 409, "ALREADY_MARKED", "slotId", expected);
    }
    expect(f.rows()).toEqual([{ date: TODAY, slotId: EVENING, ...expected }]);
  });

  test("20 parallel PUTs from two members create exactly one row and one change notification", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const members = [await f.add("An"), await f.add("Bình")];
    onChange.mockClear();
    const attempts = Array.from({ length: 20 }, (_, index) => members[index % 2]!);
    const responses = await Promise.all(attempts.map((member) => f.mark("PUT", member.cookie)));
    expect(responses.filter((response) => response.status === 201)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 200)).toHaveLength(9);
    expect(responses.filter((response) => response.status === 409)).toHaveLength(10);
    const winnerIndex = responses.findIndex((response) => response.status === 201);
    const expected = { memberId: attempts[winnerIndex]!.memberId, markedAt: FIXED_NOW };
    for (const [index, response] of responses.entries()) {
      if (attempts[index]!.memberId === expected.memberId) {
        await saved(response, index === winnerIndex ? 201 : 200, expected);
      } else {
        await error(response, 409, "ALREADY_MARKED", "slotId", expected);
      }
    }
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
    const marks = await f.slotMarks(members[0]!.cookie);
    expect(marks[MORNING]).toEqual(expected);
    expect(marks[EVENING]).toBeNull();
    await waitUntil(() => onChange.mock.calls.length === 1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test("simultaneous marks from two devices of one member return the same mark and emit once", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    const otherDevice = await f.secondDevice(owner.memberId);
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };
    const responses = await Promise.all([
      f.mark("PUT", owner.cookie), f.mark("PUT", otherDevice.cookie),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
    for (const response of responses) await saved(response, response.status, expected);
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
    await waitUntil(() => onChange.mock.calls.length === 1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(done(MORNING, expected, "07:00"));
  });

  test("only the owner can delete, using either device; repeated and empty deletes change nothing", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    const otherDevice = await f.secondDevice(owner.memberId);
    const other = await f.add("Bình");
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };
    await saved(await f.mark("PUT", owner.cookie), 201, expected);
    await waitUntil(() => onChange.mock.calls.length === 1);
    await error(await f.mark("DELETE", other.cookie), 403, "NOT_YOUR_MARK", "slotId", expected);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
    await f.clock(FIXED_NOW + 30_000);
    await empty(await f.mark("DELETE", otherDevice.cookie));
    await waitUntil(() => onChange.mock.calls.length === 2);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls).toEqual([
      [done(MORNING, expected, "07:00")],
      [{
        kind: "undone", date: "2026-09-27", slotId: 1, choreId: 1, memberId: owner.memberId, markedAt: FIXED_NOW,
        choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      }],
    ]);
    expect(f.rows()).toEqual([]);
    expect((await f.slotMarks(owner.cookie))[MORNING]).toBeNull();
    await empty(await f.mark("DELETE", owner.cookie));
    await empty(await f.mark("DELETE", other.cookie));
    await empty(await f.mark("DELETE", owner.cookie, TODAY, EVENING));
    expect(onChange).toHaveBeenCalledTimes(2);

    await f.clock(FIXED_NOW + 60_000);
    const replacement = { memberId: other.memberId, markedAt: FIXED_NOW + 60_000 };
    await saved(await f.mark("PUT", other.cookie), 201, replacement);
    await waitUntil(() => onChange.mock.calls.length === 3);
    await error(await f.mark("DELETE", owner.cookie), 403, "NOT_YOUR_MARK", "slotId", replacement);
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenLastCalledWith(done(MORNING, replacement, "07:00"));
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...replacement }]);
  });

  for (const method of ["PUT", "DELETE"] as const) {
    test(`${method} validates device, then slot, then date, without changing stored marks`, async () => {
      const onChange = mock(() => {});
      const f = fixture(onChange);
      await f.clock(FIXED_NOW);
      const owner = await f.add("An");
      onChange.mockClear();
      for (const cookie of [undefined, "toggle_device=unknown"]) {
        await error(await f.mark(method, cookie), 401, "NO_ACCESS", null);
        await error(await f.mark(method, cookie, "2026-13-99", "abc"), 401, "NO_ACCESS", null);
      }
      for (const slot of ["abc", "morning", "-1", "1.5", "999"]) {
        await error(await f.mark(method, owner.cookie, TODAY, slot), 404, "SLOT_NOT_FOUND", "slotId");
      }
      await error(await f.mark(method, owner.cookie, "2026-13-99", "abc"), 404, "SLOT_NOT_FOUND", "slotId");
      await error(await f.mark(method, owner.cookie, "2026-09-26", EVENING), 409, "DAY_OVER", "date");
      for (const date of ["2026-09-26", "2026-09-28", "2026-13-99", "2026-02-30", "2026-9-27", "not-a-date"]) {
        await error(await f.mark(method, owner.cookie, date), 409, "DAY_OVER", "date");
      }
      expect(f.rows()).toEqual([]);
      expect(onChange).not.toHaveBeenCalled();
    });
  }

  test("rejects unsupported mark methods before validating credentials or path fields", async () => {
    const f = fixture();
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    const response = await f.request("/api/marks/2026-13-99/abc", {
      method: "GET",
      headers: { Cookie: owner.cookie },
    });

    await error(response, 404, "NOT_FOUND", null);
    expect(f.rows()).toEqual([]);
  });

  test("allows either slot before or after its scheduled time within the Vietnam day", async () => {
    const f = fixture();
    const owner = await f.add("An");
    // Vietnam 00:01 and 23:59 on 27 September.
    for (const timestamp of [Date.UTC(2026, 8, 26, 17, 1), Date.UTC(2026, 8, 27, 16, 59)]) {
      await f.clock(timestamp);
      for (const slot of [MORNING, EVENING]) {
        await saved(await f.mark("PUT", owner.cookie, TODAY, slot), 201, {
          memberId: owner.memberId, markedAt: timestamp,
        });
        await empty(await f.mark("DELETE", owner.cookie, TODAY, slot));
      }
    }
  });

  test("Vietnam midnight clears today's slots and rejects the old date", async () => {
    const onChange = mock(() => {});
    const f = fixture(onChange);
    // Vietnam 23:59:59 on 27 September, then exactly 00:00 on 28 September.
    const beforeMidnight = Date.UTC(2026, 8, 27, 16, 59, 59);
    const midnight = Date.UTC(2026, 8, 27, 17);
    await f.clock(beforeMidnight);
    const owner = await f.add("An");
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: beforeMidnight };
    for (const slot of [MORNING, EVENING]) {
      await saved(await f.mark("PUT", owner.cookie, TODAY, slot), 201, expected);
    }
    await waitUntil(() => onChange.mock.calls.length === 2);
    const before = await f.today(owner.cookie);
    expect(before.date).toBe(TODAY);
    expect(await f.slotMarks(owner.cookie)).toMatchObject({ [MORNING]: expected, [EVENING]: expected });
    await f.clock(midnight);
    const after = await f.today(owner.cookie);
    expect(after.now).toBe(midnight);
    expect(after.date).toBe("2026-09-28");
    expect(await f.slotMarks(owner.cookie)).toMatchObject({ [MORNING]: null, [EVENING]: null });
    for (const method of ["PUT", "DELETE"] as const) {
      for (const slot of [MORNING, EVENING]) {
        await error(await f.mark(method, owner.cookie, TODAY, slot), 409, "DAY_OVER", "date");
      }
    }
    expect(onChange).toHaveBeenCalledTimes(2);
    const newMark = { memberId: owner.memberId, markedAt: midnight };
    await saved(await f.mark("PUT", owner.cookie, "2026-09-28"), 201, newMark);
    await waitUntil(() => onChange.mock.calls.length === 3);
    expect(await f.slotMarks(owner.cookie)).toMatchObject({ [MORNING]: newMark, [EVENING]: null });
    expect(f.rows()).toEqual([
      { date: TODAY, slotId: MORNING, ...expected },
      { date: TODAY, slotId: EVENING, ...expected },
      { date: "2026-09-28", slotId: MORNING, ...newMark },
    ]);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  test("PUT and DELETE reply after saving without awaiting a blocked onChange callback", async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let blocking = false;
    const onChange = mock(() => blocking ? blocked : undefined);
    const f = fixture(onChange);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await f.clock(FIXED_NOW);
      const owner = await f.add("An");
      onChange.mockClear();
      blocking = true;
      const operations = async () => {
        const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };
        await saved(await f.mark("PUT", owner.cookie), 201, expected);
        await waitUntil(() => onChange.mock.calls.length === 1);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith(done(MORNING, expected, "07:00"));
        expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
        await empty(await f.mark("DELETE", owner.cookie));
        await waitUntil(() => onChange.mock.calls.length === 2);
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(onChange).toHaveBeenLastCalledWith(undone(MORNING, expected, "07:00"));
        expect(f.rows()).toEqual([]);
      };
      await Promise.race([
        operations(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Mark reply awaited the blocked onChange callback")), 1_000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      release();
    }
  });

  test("a synchronous onChange failure cannot change a successful mark reply", async () => {
    const onChange = mock(() => { throw new Error("sync callback failure"); });
    const f = fixture(onChange);
    await f.clock(FIXED_NOW);
    const owner = await f.add("An");
    onChange.mockClear();
    const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };

    await saved(await f.mark("PUT", owner.cookie), 201, expected);
    await waitUntil(() => onChange.mock.calls.length === 1);
    expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
  });

  test("a rejected onChange promise is handled without an unhandled rejection", async () => {
    const unhandled = mock(() => {});
    process.on("unhandledRejection", unhandled);
    try {
      const onChange = mock(() => Promise.reject(new Error("async callback failure")));
      const f = fixture(onChange);
      await f.clock(FIXED_NOW);
      const owner = await f.add("An");
      onChange.mockClear();
      const expected = { memberId: owner.memberId, markedAt: FIXED_NOW };

      await saved(await f.mark("PUT", owner.cookie), 201, expected);
      await waitUntil(() => onChange.mock.calls.length === 1);
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
      expect(f.rows()).toEqual([{ date: TODAY, slotId: MORNING, ...expected }]);
    } finally {
      process.removeListener("unhandledRejection", unhandled);
    }
  });
});
