import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

// 27 September 2026, 07:12 in Vietnam. Expected dates are deliberately literal.
const vn = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const TODAY = "2026-09-27";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];

type Identity = { memberId: number; cookie: string };
type Skip = { date: string; memberId: number; skippedAt: number };
type Chore = {
  id: number; name: string; private: boolean; skip: Skip | null; missed: number; dueToday: boolean;
  overdue: { date: string; days: number } | null; slots: { id: number; time: string }[];
};

async function fixture(startAt = vn(TODAY, "07:12")) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-private-"));
  directories.push(dataDir);
  setNowOverride(startAt);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const send = (method: string, path: string, who: Identity, body?: unknown) => request(path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: who.cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = (statement: string, ...params: (string | number | null)[]) => {
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try { return db.query(statement).all(...params); } finally { db.close(); }
  };
  async function clock(timestamp: number) {
    const response = await request("/__test/now", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ now: timestamp }),
    });
    expect(response.status).toBe(204);
  }
  async function join_(name: string): Promise<Identity> {
    const response = await request(`/api/families/${familyKey}/members`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color: "#F4C6D3", emoji: "🌸", language: "vi" }),
    });
    expect(response.status).toBe(201);
    const { member } = await response.json();
    return { memberId: member.id as number, cookie: response.headers.get("set-cookie")!.split(";")[0]! };
  }
  async function today(who: Identity): Promise<Chore[]> {
    const response = await send("GET", "/api/today", who);
    expect(response.status).toBe(200);
    return (await response.json()).chores;
  }
  async function create(who: Identity, extra: Record<string, unknown> = {}): Promise<Chore> {
    const response = await send("POST", "/api/chores", who, {
      name: "Uống thuốc", emoji: "💊", schedule: { kind: "daily" }, slots: [{ time: "21:00" }], ...extra,
    });
    expect(response.status).toBe(201);
    return (await response.json()).chore;
  }

  const events: { kind: string; choreId: number; date: string }[] = [];
  server.pusher.send = ({ kind, choreId, date }) => { events.push({ kind, choreId, date }); };
  await clock(startAt);
  const papa = await join_("Papa");
  const bin = await join_("Bin");
  const mom = await join_("Mom");
  const skip = (method: "PUT" | "DELETE", choreId: number, who: Identity) => f.send(method, `/api/chores/${choreId}/skip`, who);
  const f = { server, request, send, sql, clock, today, create, events, papa, bin, mom };
  return { ...f, skip };
}

async function error(response: Response, status: number, code: string, field: string | null) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, field } });
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("private chores", () => {
  test("only the creator sees a private chore on Today", async () => {
    const f = await fixture();
    const shared = await f.create(f.papa);
    const mine = await f.create(f.bin, { name: "Nhật ký", private: true, slots: [{ time: "22:00" }] });
    expect(shared.private).toBe(false);
    expect(mine.private).toBe(true);

    expect((await f.today(f.bin)).map(({ id, private: p }) => ({ id, private: p })))
      .toEqual([{ id: shared.id, private: false }, { id: mine.id, private: true }]);
    expect((await f.today(f.papa)).map(({ id }) => id)).toEqual([shared.id]);
    expect((await f.today(f.mom)).map(({ id }) => id)).toEqual([shared.id]);
  });

  test("others cannot change, delete, mute, or mark it; it reads as missing", async () => {
    const f = await fixture();
    const mine = await f.create(f.bin, { private: true });
    const slotId = mine.slots[0]!.id;
    const missingId = 999;

    // Papa is a manager: an unknown chore reads 404 to him, and so does this one.
    await error(await f.send("PATCH", `/api/chores/${mine.id}`, f.papa, { name: "X" }), 404, "CHORE_NOT_FOUND", "choreId");
    await error(await f.send("DELETE", `/api/chores/${mine.id}`, f.papa), 404, "CHORE_NOT_FOUND", "choreId");
    // Mom is a plain member: an unknown chore reads NOT_MANAGER to her, and so does this one.
    await error(await f.send("PATCH", `/api/chores/${missingId}`, f.mom, { name: "X" }), 403, "NOT_MANAGER", null);
    await error(await f.send("PATCH", `/api/chores/${mine.id}`, f.mom, { name: "X" }), 403, "NOT_MANAGER", null);
    for (const who of [f.papa, f.mom]) {
      await error(await f.send("PUT", `/api/members/current/muted-chores/${mine.id}`, who), 404, "CHORE_NOT_FOUND", "choreId");
      await error(await f.send("DELETE", `/api/members/current/muted-chores/${mine.id}`, who), 404, "CHORE_NOT_FOUND", "choreId");
      await error(await f.send("PUT", `/api/marks/${TODAY}/${slotId}`, who), 404, "SLOT_NOT_FOUND", "slotId");
      await error(await f.send("DELETE", `/api/marks/${TODAY}/${slotId}`, who), 404, "SLOT_NOT_FOUND", "slotId");
    }
    expect(f.sql("SELECT * FROM mute")).toEqual([]);
    expect(f.sql("SELECT * FROM mark")).toEqual([]);
    expect(f.sql("SELECT name, deletedAt FROM chore")).toEqual([{ name: "Uống thuốc", deletedAt: null }]);

    // The creator still can.
    expect((await f.send("PUT", `/api/members/current/muted-chores/${mine.id}`, f.bin)).status).toBe(204);
    expect((await f.send("PUT", `/api/marks/${TODAY}/${slotId}`, f.bin)).status).toBe(201);
    expect((await f.send("PATCH", `/api/chores/${mine.id}`, f.bin, { name: "Y" })).status).toBe(200);
  });

  test("a mark on someone else's private slot answers as a missing slot, even on its late day", async () => {
    const f = await fixture(vn("2026-09-26", "07:12"));
    // 2026-09-26 is a Saturday. On Monday the chore is 2 days late.
    const chore = await f.create(f.bin, { private: true, schedule: { kind: "weekdays", weekdays: [6] } });
    const slotId = chore.slots[0]!.id;
    await f.clock(vn("2026-09-28", "07:12"));
    expect((await f.today(f.bin)).find(({ id }) => id === chore.id)!.overdue?.date).toBe("2026-09-26");
    for (const date of ["2026-09-28", "2026-09-27", "2026-09-26"]) {
      for (const method of ["PUT", "DELETE"]) {
        const hidden = await f.send(method, `/api/marks/${date}/${slotId}`, f.mom);
        const missing = await f.send(method, `/api/marks/${date}/999`, f.mom);
        expect([hidden.status, await hidden.json()]).toEqual([missing.status, await missing.json()]);
      }
    }
  });

  test("a mark made while public cannot be undone by its marker once the chore is private", async () => {
    const f = await fixture();
    const chore = await f.create(f.bin);
    const slotId = chore.slots[0]!.id;
    expect((await f.send("PUT", `/api/marks/${TODAY}/${slotId}`, f.mom)).status).toBe(201);
    expect((await f.send("PATCH", `/api/chores/${chore.id}`, f.bin, { private: true })).status).toBe(200);
    await error(await f.send("DELETE", `/api/marks/${TODAY}/${slotId}`, f.mom), 404, "SLOT_NOT_FOUND", "slotId");
    expect(f.sql("SELECT memberId FROM mark")).toEqual([{ memberId: f.mom.memberId }]);
  });

  test("History hides its lines, its chip, and its filter from everyone but the creator", async () => {
    const f = await fixture();
    const shared = await f.create(f.papa, { slots: [{ time: "08:00" }] });
    const mine = await f.create(f.bin, { private: true, slots: [{ time: "09:00" }] });
    await f.clock(vn("2026-09-28", "10:00"));

    const history = async (who: Identity, query = "") => {
      const response = await f.send("GET", `/api/history${query}`, who);
      return { status: response.status, body: await response.json() };
    };
    const papa = (await history(f.papa)).body;
    expect(papa.chores.map(({ id }: { id: number }) => id)).toEqual([shared.id]);
    expect(papa.days[0]).toEqual({
      date: TODAY,
      lines: [{ slotId: shared.slots[0]!.id, choreId: shared.id, time: "08:00", outcome: { kind: "notDone" } }],
    });
    for (const who of [f.papa, f.mom]) {
      expect(await history(who, `?choreId=${mine.id}`))
        .toEqual({ status: 404, body: { error: { code: "CHORE_NOT_FOUND", field: "choreId" } } });
    }

    const bin = (await history(f.bin)).body;
    expect(bin.chores.map(({ id }: { id: number }) => id)).toEqual([shared.id, mine.id]);
    expect(bin.days[0].lines.map(({ choreId }: { choreId: number }) => choreId)).toEqual([shared.id, mine.id]);
    const filtered = await history(f.bin, `?choreId=${mine.id}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.days.map(({ date }: { date: string }) => date)).toEqual([TODAY]);
  });

  test("only the creator may set or change private", async () => {
    const f = await fixture();
    const binChore = await f.create(f.bin);
    await error(await f.send("PATCH", `/api/chores/${binChore.id}`, f.papa, { private: true }), 403, "NOT_CREATOR", "private");
    await error(await f.send("PATCH", `/api/chores/${binChore.id}`, f.papa, { private: false }), 403, "NOT_CREATOR", "private");
    await error(await f.send("PATCH", `/api/chores/${binChore.id}`, f.bin, { private: "yes" }), 422, "PRIVATE_INVALID", "private");

    const on = await f.send("PATCH", `/api/chores/${binChore.id}`, f.bin, { private: true });
    expect(on.status).toBe(200);
    expect((await on.json()).chore.private).toBe(true);
    const off = await f.send("PATCH", `/api/chores/${binChore.id}`, f.bin, { private: false });
    expect((await off.json()).chore.private).toBe(false);
    expect((await f.today(f.papa)).map(({ id }) => id)).toEqual([binChore.id]);

    // A chore from before v3 has no creator, so it can never be private.
    f.sql("UPDATE chore SET createdBy = NULL WHERE id = ?", binChore.id);
    await error(await f.send("PATCH", `/api/chores/${binChore.id}`, f.papa, { private: true }), 403, "NOT_CREATOR", "private");
    expect(f.sql("SELECT private FROM chore")).toEqual([{ private: 0 }]);
  });
});

describe("skip a turn", () => {
  test("skips today's turn for the whole family; the skipper re-skips, others are refused", async () => {
    const f = await fixture();
    const chore = await f.create(f.bin);
    const at = vn(TODAY, "07:12");

    const first = await f.skip("PUT", chore.id, f.bin);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({ skip: { date: TODAY, memberId: f.bin.memberId, skippedAt: at } });
    const again = await f.skip("PUT", chore.id, f.bin);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ skip: { date: TODAY, memberId: f.bin.memberId, skippedAt: at } });
    const other = await f.skip("PUT", chore.id, f.mom);
    expect(other.status).toBe(409);
    expect(await other.json()).toEqual({
      error: { code: "ALREADY_SKIPPED", field: "choreId" },
      skip: { date: TODAY, memberId: f.bin.memberId, skippedAt: at },
    });

    // Every member who can see the chore gets the skip; the screen decides who sees it.
    for (const who of [f.bin, f.mom, f.papa]) {
      expect((await f.today(who))[0]!.skip).toEqual({ date: TODAY, memberId: f.bin.memberId, skippedAt: at });
    }
    for (const who of [f.bin, f.mom]) {
      await error(await f.send("PUT", `/api/marks/${TODAY}/${chore.slots[0]!.id}`, who), 409, "SKIPPED", "slotId");
    }
    expect(f.sql("SELECT * FROM mark")).toEqual([]);
  });

  test("refuses chores with two times, paused chores, turns not open, and marked turns", async () => {
    const f = await fixture();
    const twoTimes = await f.create(f.bin, { slots: [{ time: "08:00" }, { time: "20:00" }] });
    await error(await f.skip("PUT", twoTimes.id, f.bin), 409, "CANNOT_SKIP", "choreId");

    const paused = await f.create(f.bin, { name: "Paused" });
    expect((await f.send("PATCH", `/api/chores/${paused.id}`, f.bin, { paused: true })).status).toBe(200);
    await error(await f.skip("PUT", paused.id, f.bin), 409, "CANNOT_SKIP", "choreId");

    // 2026-09-27 is a Sunday; a Monday chore made today has no open turn.
    const monday = await f.create(f.bin, { name: "Monday", schedule: { kind: "weekdays", weekdays: [1] } });
    await error(await f.skip("PUT", monday.id, f.bin), 409, "CANNOT_SKIP", "choreId");

    const marked = await f.create(f.bin, { name: "Marked" });
    expect((await f.send("PUT", `/api/marks/${TODAY}/${marked.slots[0]!.id}`, f.mom)).status).toBe(201);
    await error(await f.skip("PUT", marked.id, f.bin), 409, "CANNOT_SKIP", "choreId");

    await error(await f.skip("PUT", 999, f.bin), 404, "CHORE_NOT_FOUND", "choreId");
    await error(await f.skip("PUT", Number.MAX_SAFE_INTEGER + 2, f.bin), 404, "CHORE_NOT_FOUND", "choreId");
    expect((await f.send("DELETE", `/api/chores/${marked.id}`, f.bin)).status).toBe(204);
    await error(await f.skip("PUT", marked.id, f.bin), 404, "CHORE_NOT_FOUND", "choreId");
    expect(f.sql("SELECT * FROM skip")).toEqual([]);
  });

  test("skip needs a joined device", async () => {
    const f = await fixture();
    const chore = await f.create(f.bin);
    for (const method of ["PUT", "DELETE"]) {
      await error(await f.request(`/api/chores/${chore.id}/skip`, { method }), 401, "NO_ACCESS", null);
    }
  });

  test("a second time added to a skipped chore ends the skip", async () => {
    const f = await fixture();
    const chore = await f.create(f.bin);
    expect((await f.skip("PUT", chore.id, f.bin)).status).toBe(201);
    const slots = [{ id: chore.slots[0]!.id, time: "21:00" }, { time: "22:00" }];
    expect((await f.send("PATCH", `/api/chores/${chore.id}`, f.papa, { slots })).status).toBe(200);
    expect(f.sql("SELECT * FROM skip")).toEqual([]);
    const seen = (await f.today(f.mom)).find(({ id }) => id === chore.id)!;
    expect(seen.skip).toBeNull();
    expect((await f.send("PUT", `/api/marks/${TODAY}/${seen.slots[1]!.id}`, f.mom)).status).toBe(201);
  });

  test("someone else's private chore cannot be skipped or unskipped", async () => {
    const f = await fixture();
    const mine = await f.create(f.bin, { private: true });
    for (const who of [f.papa, f.mom]) {
      await error(await f.skip("PUT", mine.id, who), 404, "CHORE_NOT_FOUND", "choreId");
      await error(await f.skip("DELETE", mine.id, who), 404, "CHORE_NOT_FOUND", "choreId");
    }
    expect((await f.skip("PUT", mine.id, f.bin)).status).toBe(201);
  });

  test("only the skipper undoes a skip; then the turn can be marked", async () => {
    const f = await fixture();
    const chore = await f.create(f.bin);
    expect((await f.skip("DELETE", chore.id, f.bin)).status).toBe(204);
    expect((await f.skip("PUT", chore.id, f.bin)).status).toBe(201);

    const refused = await f.skip("DELETE", chore.id, f.mom);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({
      error: { code: "NOT_YOUR_SKIP", field: "choreId" },
      skip: { date: TODAY, memberId: f.bin.memberId, skippedAt: vn(TODAY, "07:12") },
    });
    expect((await f.skip("DELETE", chore.id, f.bin)).status).toBe(204);
    expect(f.sql("SELECT * FROM skip")).toEqual([]);
    expect((await f.today(f.bin))[0]!.skip).toBeNull();
    expect((await f.send("PUT", `/api/marks/${TODAY}/${chore.slots[0]!.id}`, f.mom)).status).toBe(201);
  });

  test("a skipped turn sends no reminder or late alert, even after the skip is undone", async () => {
    const f = await fixture();
    const skipped = await f.create(f.bin, { name: "A", slots: [{ time: "08:00" }] });
    const plain = await f.create(f.bin, { name: "B", slots: [{ time: "08:00" }] });
    expect((await f.skip("PUT", skipped.id, f.bin)).status).toBe(201);
    await f.clock(vn(TODAY, "08:00"));
    await f.clock(vn(TODAY, "09:00"));
    expect((await f.skip("DELETE", skipped.id, f.bin)).status).toBe(204);
    await f.clock(vn(TODAY, "09:30"));
    expect(f.events).toEqual([
      { kind: "reminder", choreId: plain.id, date: TODAY },
      { kind: "late", choreId: plain.id, date: TODAY },
    ]);
  });

  test("skips a days-late turn: no days-late alert, no mark, and the next turn is open again", async () => {
    const f = await fixture();
    // 2026-09-27 is a Sunday: both chores are due today, then late from Monday.
    const skipped = await f.create(f.bin, { name: "A", schedule: { kind: "weekdays", weekdays: [7] }, slots: [{ time: "08:00" }] });
    const plain = await f.create(f.bin, { name: "B", schedule: { kind: "weekdays", weekdays: [7] }, slots: [{ time: "08:00" }] });
    await f.clock(vn("2026-09-28", "07:00"));
    f.events.length = 0;

    const response = await f.skip("PUT", skipped.id, f.mom);
    expect(response.status).toBe(201);
    expect((await response.json()).skip.date).toBe(TODAY);
    const card = (await f.today(f.mom)).find(({ id }) => id === skipped.id)!;
    expect(card.overdue).toMatchObject({ date: TODAY, days: 1 });
    expect(card.skip).toMatchObject({ date: TODAY, memberId: f.mom.memberId });
    await error(await f.send("PUT", `/api/marks/${TODAY}/${skipped.slots[0]!.id}`, f.bin), 409, "SKIPPED", "slotId");

    await f.clock(vn("2026-09-28", "08:00"));
    expect(f.events).toEqual([{ kind: "overdue", choreId: plain.id, date: TODAY }]);
    // Undone inside the alert hour: the claimed alert does not come back.
    expect((await f.skip("DELETE", skipped.id, f.mom)).status).toBe(204);
    expect((await f.skip("PUT", skipped.id, f.mom)).status).toBe(201);
    await f.clock(vn("2026-09-29", "08:00"));
    expect(f.events.filter(({ choreId }) => choreId === skipped.id)).toEqual([]);

    await f.clock(vn("2026-10-04", "07:00"));
    const next = (await f.today(f.mom)).find(({ id }) => id === skipped.id)!;
    expect(next).toMatchObject({ dueToday: true, overdue: null, skip: null });
    expect((await f.send("PUT", `/api/marks/2026-10-04/${skipped.slots[0]!.id}`, f.bin)).status).toBe(201);
  });

  test("History shows a skipped turn as skipped, and a done mark over a skip as done", async () => {
    const f = await fixture();
    const skipped = await f.create(f.bin, { name: "A", slots: [{ time: "08:00" }] });
    const done = await f.create(f.bin, { name: "B", slots: [{ time: "09:00" }] });
    expect((await f.skip("PUT", skipped.id, f.mom)).status).toBe(201);
    f.sql("INSERT INTO skip VALUES (?, ?, ?, 1)", done.id, TODAY, f.mom.memberId);
    f.sql("INSERT INTO mark VALUES (?, ?, ?, 5)", TODAY, done.slots[0]!.id, f.bin.memberId);
    await f.clock(vn("2026-09-28", "07:00"));
    const response = await f.send("GET", "/api/history", f.papa);
    expect((await response.json()).days[0]).toEqual({
      date: TODAY,
      lines: [
        { slotId: skipped.slots[0]!.id, choreId: skipped.id, time: "08:00", outcome: { kind: "skipped", memberId: f.mom.memberId } },
        { slotId: done.slots[0]!.id, choreId: done.id, time: "09:00", outcome: { kind: "done", memberId: f.bin.memberId, markedAt: 5 } },
      ],
    });
  });
});

describe("missed turns", () => {
  // A daily 21:00 chore made on 2026-09-22, done only on 2026-09-24.
  async function daily() {
    const f = await fixture(vn("2026-09-22", "07:12"));
    const chore = await f.create(f.bin);
    await f.clock(vn("2026-09-24", "21:05"));
    expect((await f.send("PUT", `/api/marks/2026-09-24/${chore.slots[0]!.id}`, f.mom)).status).toBe(201);
    await f.clock(vn(TODAY, "07:12"));
    const missed = async () => (await f.today(f.mom)).find(({ id }) => id === chore.id)!.missed;
    return { ...f, chore, missed };
  }

  test("counts the turns since the last done one", async () => {
    const f = await daily();
    // 2026-09-25 and 2026-09-26 were not done; 2026-09-24 was.
    expect(await f.missed()).toBe(2);
  });

  test("passes over paused and late-start turns, and stops at a skipped one", async () => {
    const f = await daily();
    f.sql("UPDATE slotDay SET paused = 1 WHERE date = '2026-09-25'");
    expect(await f.missed()).toBe(1);
    f.sql("UPDATE slotDay SET lateStart = 1 WHERE date = '2026-09-26'");
    expect(await f.missed()).toBe(0);
    f.sql("UPDATE slotDay SET paused = 0, lateStart = 0");
    f.sql("INSERT INTO skip VALUES (?, '2026-09-25', ?, 1)", f.chore.id, f.mom.memberId);
    expect(await f.missed()).toBe(1);
  });

  test("counts the turns of a removed time", async () => {
    const f = await daily();
    expect((await f.send("PATCH", `/api/chores/${f.chore.id}`, f.bin, { slots: [{ time: "22:00" }] })).status).toBe(200);
    expect(await f.missed()).toBe(2);
  });

  test("a chore with two times never counts", async () => {
    const f = await fixture(vn("2026-09-22", "07:12"));
    const chore = await f.create(f.bin, { slots: [{ time: "20:00" }, { time: "21:00" }] });
    await f.clock(vn(TODAY, "07:12"));
    expect((await f.today(f.mom)).find(({ id }) => id === chore.id)!.missed).toBe(0);
  });

  test("a weekly chore missed last week counts 1 on its turn today", async () => {
    // 2026-09-20 and 2026-09-27 are Sundays.
    const f = await fixture(vn("2026-09-20", "07:12"));
    const chore = await f.create(f.bin, { schedule: { kind: "weekdays", weekdays: [7] } });
    await f.clock(vn(TODAY, "07:12"));
    expect((await f.today(f.mom)).find(({ id }) => id === chore.id)).toMatchObject({ dueToday: true, overdue: null, missed: 1 });
  });

  test("a days-late weekly chore counts the turns before its late one", async () => {
    // Thursdays 2026-09-10, 09-17 and 09-24: 09-10 done, the other two not; 09-24 is 3 days late.
    const f = await fixture(vn("2026-09-10", "07:12"));
    const chore = await f.create(f.bin, { schedule: { kind: "weekdays", weekdays: [4] } });
    await f.clock(vn("2026-09-10", "21:05"));
    expect((await f.send("PUT", `/api/marks/2026-09-10/${chore.slots[0]!.id}`, f.mom)).status).toBe(201);
    await f.clock(vn(TODAY, "07:12"));
    expect((await f.today(f.mom)).find(({ id }) => id === chore.id))
      .toMatchObject({ dueToday: false, overdue: { date: "2026-09-24", days: 3 }, missed: 1 });
  });

  test("a weekly chore done on its last turn counts 0 between turns", async () => {
    // Thursdays 2026-09-10, 09-17 and 09-24: only 09-24 done, on the day; today is Sunday.
    const f = await fixture(vn("2026-09-10", "07:12"));
    const chore = await f.create(f.bin, { schedule: { kind: "weekdays", weekdays: [4] } });
    await f.clock(vn("2026-09-24", "21:05"));
    expect((await f.send("PUT", `/api/marks/2026-09-24/${chore.slots[0]!.id}`, f.mom)).status).toBe(201);
    await f.clock(vn(TODAY, "07:12"));
    expect((await f.today(f.mom)).find(({ id }) => id === chore.id))
      .toMatchObject({ dueToday: false, overdue: null, missed: 0 });
  });

  test("a chore with no open turn counts back from today", async () => {
    const f = await daily();
    expect((await f.send("PATCH", `/api/chores/${f.chore.id}`, f.bin, { paused: true })).status).toBe(200);
    expect(await f.missed()).toBe(2);
  });
});
