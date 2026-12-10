import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

// 27 September 2026, 07:12 in Vietnam. Expected dates are deliberately literal.
const FIXED_NOW = Date.UTC(2026, 8, 27, 0, 12);
const TODAY = "2026-09-27";
const TWO_DAYS_LATER = Date.UTC(2026, 8, 29, 0, 12);

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
const controllers: AbortController[] = [];

type Chore = {
  id: number;
  name: string;
  note: string | null;
  schedule: Record<string, unknown>;
  pause: { until: string | null } | null;
  dueToday: boolean;
  allDay: boolean;
  slots: { id: number; time: string | null; mark: { memberId: number; markedAt: number } | null }[];
};

async function fixture(startAt = FIXED_NOW) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-chores-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  setNowOverride(startAt);
  const server = startServer({ dataDir, port: 0, test: true });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const send = (method: string, path: string, cookie: string, body?: unknown) => request(path, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = (statement: string, ...params: (string | number)[]) => {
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
  async function join_(name: string) {
    const response = await request(`/api/families/${familyKey}/members`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color: "#F4C6D3", emoji: "🌸", language: "vi" }),
    });
    expect(response.status).toBe(201);
    const { member } = await response.json();
    return { memberId: member.id as number, cookie: response.headers.get("set-cookie")!.split(";")[0] };
  }

  await clock(startAt);
  const manager = await join_("Papa");
  sql("UPDATE member SET role = 'manager' WHERE id = ?", manager.memberId);
  const member = await join_("Bin");

  const post = (body: unknown, cookie = manager.cookie) => send("POST", "/api/chores", cookie, body);
  const patch = (id: number | string, body: unknown, cookie = manager.cookie) =>
    send("PATCH", `/api/chores/${id}`, cookie, body);
  const remove = (id: number | string, cookie = manager.cookie) => send("DELETE", `/api/chores/${id}`, cookie);
  const mark = (slotId: number, date = TODAY) => send("PUT", `/api/marks/${date}/${slotId}`, member.cookie);
  async function chores(): Promise<Chore[]> {
    const response = await send("GET", "/api/today", manager.cookie);
    expect(response.status).toBe(200);
    return (await response.json()).chores;
  }
  async function created(body: unknown): Promise<Chore> {
    const response = await post(body);
    expect(response.status).toBe(201);
    return (await response.json()).chore;
  }
  async function patched(id: number, body: unknown): Promise<Chore> {
    const response = await patch(id, body);
    expect(response.status).toBe(200);
    return (await response.json()).chore;
  }
  return { server, request, manager, member, post, patch, remove, mark, chores, created, patched, clock, sql };
}

async function reminderFixture() {
  const f = await fixture(Date.parse("2026-09-27T06:59:00+07:00"));
  const events: { kind: string; slotTime: string }[] = [];
  f.server.pusher.send = ({ kind, slotTime }) => { events.push({ kind, slotTime }); };
  // Mutation time must not tick first: the API write itself updates today's ledger.
  const at = (time: string) => setNowOverride(Date.parse(`2026-09-27T${time}:00+07:00`));
  const tick = (time: string) => {
    at(time);
    f.server.reminders.tick();
  };
  return { ...f, events, at, tick };
}

async function error(response: Response, status: number, code: string, field: string | null) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, field } });
}

async function within<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`No frame within ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } finally { clearTimeout(timer); }
}

async function openStream(f: Awaited<ReturnType<typeof fixture>>) {
  const controller = new AbortController();
  controllers.push(controller);
  const response = await f.request("/api/events", { headers: { Cookie: f.member.cookie }, signal: controller.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  return () => within((async () => {
    while (true) {
      const boundary = buffered.indexOf("\n\n");
      if (boundary !== -1) {
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        if (frame.startsWith(":")) continue;
        return frame;
      }
      const { done, value } = await reader.read();
      if (done) throw new Error("Stream closed");
      buffered += decoder.decode(value, { stream: true });
    }
  })(), 1_000);
}

const DAILY = { name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, slots: [{ time: "07:00" }, { time: "19:00" }] };

afterEach(async () => {
  while (controllers.length) controllers.pop()!.abort();
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("POST /api/chores", () => {
  test("a manager adds an every-N-days chore anchored today, and the stream hears it", async () => {
    const f = await fixture();
    const next = await openStream(f);
    const response = await f.post({
      name: "Tưới cây", emoji: "🪴", note: " ", schedule: { kind: "everyN", n: 3, unit: "day" }, slots: [{ time: "08:00" }],
    });
    expect(response.status).toBe(201);
    const { chore } = await response.json();
    expect(chore).toMatchObject({
      name: "Tưới cây",
      emoji: "🪴",
      note: null,
      schedule: { kind: "everyN", n: 3, unit: "day", anchorDate: "2026-09-27", fromLastDone: false },
      pause: null,
      dueToday: true,
    });
    expect(chore.slots).toEqual([{ id: expect.any(Number), time: "08:00", mark: null }]);
    expect(await next()).toBe("event: changed\ndata: {}");
    expect((await f.chores()).map(({ id }) => id)).toEqual([chore.id]);
  });

  test("the note is optional and stored trimmed", async () => {
    const f = await fixture();
    const { note: _note, ...noNote } = DAILY;
    expect((await f.created(noNote)).note).toBeNull();
    expect((await f.created({ ...DAILY, note: "  Half a cup  " })).note).toBe("Half a cup");
    const stored = f.sql("SELECT note FROM chore ORDER BY id");
    expect(stored).toEqual([{ note: null }, { note: "Half a cup" }]);
  });

  test("access and field errors", async () => {
    const f = await fixture();
    const chore = await f.created(DAILY);
    await error(await f.request("/api/chores", { method: "POST", body: "{}" }), 401, "NO_ACCESS", null);
    await error(await f.request(`/api/chores/${chore.id}`, { method: "PATCH", body: "{}" }), 401, "NO_ACCESS", null);
    await error(await f.request(`/api/chores/${chore.id}`, { method: "DELETE" }), 401, "NO_ACCESS", null);
    await error(await f.post({ ...DAILY, name: "" }), 422, "CHORE_NAME_EMPTY", "name");
    expect((await f.chores()).map(({ id }) => id)).toEqual([chore.id]);
  });
});

describe("PATCH /api/chores/:choreId", () => {
  test("the anchor moves only when kind, N, unit or the last-done switch changes", async () => {
    const f = await fixture();
    const { id } = await f.created({
      name: "Tưới cây", emoji: "🪴", note: null, schedule: { kind: "everyN", n: 3, unit: "day" }, slots: [{ time: "08:00" }],
    });
    await f.clock(TWO_DAYS_LATER);
    const renamed = await f.patched(id, { name: "Tưới cây ban công" });
    expect(renamed.name).toBe("Tưới cây ban công");
    expect(renamed.schedule).toEqual({ kind: "everyN", n: 3, unit: "day", anchorDate: "2026-09-27", fromLastDone: false });
    expect(renamed.dueToday).toBe(false);
    const same = await f.patched(id, { schedule: { kind: "everyN", n: 3, unit: "day" } });
    expect(same.schedule.anchorDate).toBe("2026-09-27");

    const reset = await f.patched(id, { schedule: { kind: "everyN", n: 2, unit: "day" } });
    expect(reset.schedule).toEqual({ kind: "everyN", n: 2, unit: "day", anchorDate: "2026-09-29", fromLastDone: false });
    expect(reset.dueToday).toBe(true);

    for (const schedule of [{ n: 2, unit: "week" }, { n: 2, unit: "week", fromLastDone: true }]) {
      f.sql("UPDATE chore SET anchorDate = '2026-09-27'");
      const moved = await f.patched(id, { schedule: { kind: "everyN", ...schedule } });
      expect(moved.schedule.anchorDate).toBe("2026-09-29");
    }
  });

  test("slot edits keep ids and marks", async () => {
    const f = await fixture();
    const chore = await f.created(DAILY);
    const [a, b] = chore.slots.map(({ id }) => id);
    expect((await f.mark(a)).status).toBe(201);
    const markRows = () => f.sql("SELECT date, slotId, memberId FROM mark");
    const expectedMark = [{ date: TODAY, slotId: a, memberId: f.member.memberId }];

    let edited = await f.patched(chore.id, { slots: [{ id: a, time: "07:30" }, { id: b, time: "19:00" }] });
    expect(edited.slots.map(({ id, time }) => [id, time])).toEqual([[a, "07:30"], [b, "19:00"]]);
    expect(edited.slots[0].mark?.memberId).toBe(f.member.memberId);

    edited = await f.patched(chore.id, { slots: [{ id: b, time: "19:00" }] });
    expect(edited.slots.map(({ id }) => id)).toEqual([b]);
    expect(markRows()).toEqual(expectedMark);

    edited = await f.patched(chore.id, { slots: [{ id: b, time: "19:00" }, { time: "07:30" }] });
    expect(edited.slots.map(({ id, time }) => [id, time])).toEqual([[a, "07:30"], [b, "19:00"]]);
    expect(edited.slots[0].mark?.memberId).toBe(f.member.memberId);

    edited = await f.patched(chore.id, { slots: [{ id: a, time: "19:00" }, { id: b, time: "07:30" }] });
    expect(edited.slots.map(({ id, time }) => [id, time])).toEqual([[b, "07:30"], [a, "19:00"]]);
    expect(edited.slots[1].mark?.memberId).toBe(f.member.memberId);

    const other = await f.created({ ...DAILY, name: "Đổ rác" });
    for (const slots of [
      [{ id: 999, time: "08:00" }],
      [{ id: other.slots[0].id, time: "08:00" }],
      [{ id: a, time: "06:00" }, { id: a, time: "08:00" }],
    ]) {
      await error(await f.patch(chore.id, { slots }), 422, "SLOT_NOT_FOUND", "slots");
    }
    // A rejected edit changes nothing, and no mark is ever lost.
    const stored = (await f.chores()).find(({ id }) => id === chore.id)!;
    expect(stored.slots.map(({ id, time }) => [id, time])).toEqual([[b, "07:30"], [a, "19:00"]]);
    expect(markRows()).toEqual(expectedMark);
  });

  test("re-adding a time the same day brings back the slot removed last, with today's mark", async () => {
    const f = await fixture();
    const chore = await f.created(DAILY);
    const [a, b] = chore.slots.map(({ id }) => id);
    await f.patched(chore.id, { slots: [{ id: b, time: "19:00" }] });
    await f.clock(FIXED_NOW + 60_000);
    await f.patched(chore.id, { slots: [{ id: b, time: "07:00" }] });
    expect((await f.mark(b)).status).toBe(201);
    await f.clock(FIXED_NOW + 120_000);
    await f.patched(chore.id, { slots: [{ time: "12:00" }] });

    const back = await f.patched(chore.id, { slots: [{ time: "07:00" }] });
    expect(back.slots.map(({ id, time }) => [id, time])).toEqual([[b, "07:00"]]);
    expect(back.slots[0].mark?.memberId).toBe(f.member.memberId);
    expect(f.sql("SELECT id FROM slot WHERE id = ? AND removedAt IS NOT NULL", a)).toEqual([{ id: a }]);
  });

  test("pause, resume, and nothing to change", async () => {
    const f = await fixture();
    const chore = await f.created(DAILY);
    const next = await openStream(f);
    const paused = await f.patched(chore.id, { paused: true, pausedUntil: "2026-10-05" });
    expect(await next()).toBe("event: changed\ndata: {}");
    expect(paused.pause).toEqual({ until: "2026-10-05" });
    await error(await f.mark(chore.slots[0].id), 409, "CHORE_PAUSED", "slotId");

    expect((await f.patched(chore.id, { paused: false })).pause).toBeNull();
    expect((await f.patched(chore.id, { paused: false })).pause).toBeNull();
    await error(await f.patch(chore.id, {}), 422, "NOTHING_TO_CHANGE", null);
    await error(await f.patch(chore.id, { paused: false }, f.member.cookie), 403, "NOT_MANAGER", null);
  });
});

describe("all-day chores", () => {
  const CLEAN = { name: "Lau nhà", emoji: "🧹", note: null };

  test("a chore with no time is all day; one due every day still needs a time", async () => {
    const f = await fixture();
    await error(await f.post({ ...CLEAN, schedule: { kind: "daily" }, slots: [] }), 422, "NO_TIME", "slots");
    const chore = await f.created({ ...CLEAN, schedule: { kind: "weekdays", weekdays: [7] }, slots: [] });
    expect(chore.allDay).toBe(true);
    expect(chore.slots).toEqual([{ id: expect.any(Number), time: null, mark: null }]);
    expect(f.sql("SELECT time FROM slot WHERE choreId = ?", chore.id)).toEqual([{ time: "08:00" }]);
  });

  test("dropping every time keeps the slot and today's mark, and adding one back keeps them too", async () => {
    const f = await fixture();
    const chore = await f.created({ ...CLEAN, schedule: { kind: "weekdays", weekdays: [7] }, slots: [{ time: "07:00" }] });
    const slotId = chore.slots[0].id;
    expect((await f.mark(slotId)).status).toBe(201);
    const mark = { memberId: f.member.memberId, markedAt: FIXED_NOW };

    const allDay = await f.patched(chore.id, { slots: [] });
    expect(allDay.allDay).toBe(true);
    expect(allDay.slots).toEqual([{ id: slotId, time: null, mark }]);
    for (const schedule of [
      { kind: "daily" }, { kind: "weekdays", weekdays: [1, 2, 3, 4, 5, 6, 7] }, { kind: "everyN", n: 1, unit: "day" },
    ]) {
      await error(await f.patch(chore.id, { schedule }), 422, "NO_TIME", "slots");
    }
    expect((await f.chores())[0].schedule).toEqual({ kind: "weekdays", weekdays: [7] });

    const timed = await f.patched(chore.id, { slots: [{ time: "09:00" }] });
    expect(timed.allDay).toBe(false);
    expect(timed.slots).toEqual([{ id: slotId, time: "09:00", mark }]);
    await f.patched(chore.id, { schedule: { kind: "daily" } });
    await error(await f.patch(chore.id, { slots: [] }), 422, "NO_TIME", "slots");
  });
});

describe("chores a member added", () => {
  test("a member adds, edits, pauses, and deletes their own chore; managers keep every chore", async () => {
    const f = await fixture();
    const managers = await f.created(DAILY);
    const added = await f.post({ ...DAILY, name: "Water plants" }, f.member.cookie);
    expect(added.status).toBe(201);
    const mine: Chore & { createdBy: number | null } = (await added.json()).chore;
    expect(mine.createdBy).toBe(f.member.memberId);
    expect(managers).toMatchObject({ createdBy: f.manager.memberId });

    const renamed = await f.patch(mine.id, { name: "Water the plants" }, f.member.cookie);
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).chore.name).toBe("Water the plants");
    expect((await f.patch(mine.id, { paused: true, pausedUntil: null }, f.member.cookie)).status).toBe(200);

    // Someone else's chore, or an old chore with no creator, stays with managers.
    await error(await f.patch(managers.id, { name: "Mine now" }, f.member.cookie), 403, "NOT_MANAGER", null);
    await error(await f.remove(managers.id, f.member.cookie), 403, "NOT_MANAGER", null);
    f.sql("UPDATE chore SET createdBy = NULL WHERE id = ?", managers.id);
    await error(await f.remove(managers.id, f.member.cookie), 403, "NOT_MANAGER", null);

    expect((await f.patched(mine.id, { paused: false })).pause).toBeNull();
    expect((await f.remove(mine.id, f.member.cookie)).status).toBe(204);
    expect((await f.chores()).map(({ id }) => id)).toEqual([managers.id]);
  });

  test("a demoted creator keeps their own chores and loses everyone else's", async () => {
    const f = await fixture();
    f.sql("UPDATE member SET role = 'manager' WHERE id = ?", f.member.memberId);
    const response = await f.post(DAILY, f.member.cookie);
    const theirs = (await response.json()).chore;
    const papas = await f.created({ ...DAILY, name: "Papa's" });
    expect((await f.patch(papas.id, { name: "Edited" }, f.member.cookie)).status).toBe(200);
    f.sql("UPDATE member SET role = 'member' WHERE id = ?", f.member.memberId);
    await error(await f.patch(papas.id, { name: "Again" }, f.member.cookie), 403, "NOT_MANAGER", null);
    expect((await f.patch(theirs.id, { name: "Still mine" }, f.member.cookie)).status).toBe(200);
  });
});

describe("DELETE /api/chores/:choreId", () => {
  test("deletes softly, repeats quietly, and 404s unknown ids", async () => {
    const f = await fixture();
    const chore = await f.created(DAILY);
    const slotId = chore.slots[0].id;
    expect((await f.mark(slotId)).status).toBe(201);

    await error(await f.remove(chore.id, f.member.cookie), 403, "NOT_MANAGER", null);
    const next = await openStream(f);
    const first = await f.remove(chore.id);
    expect(first.status).toBe(204);
    expect(await next()).toBe("event: changed\ndata: {}");
    expect(await f.chores()).toEqual([]);
    expect(f.sql("SELECT slotId FROM mark")).toEqual([{ slotId }]);
    await error(await f.mark(chore.slots[1].id), 409, "CHORE_DELETED", "slotId");

    expect((await f.remove(chore.id)).status).toBe(204);
    await error(await f.remove(999), 404, "CHORE_NOT_FOUND", "choreId");
    await error(await f.patch(chore.id, { name: "Again" }), 404, "CHORE_NOT_FOUND", "choreId");
  });
});

describe("chore writes update today's reminder ledger (Vietnam time)", () => {
  test("adding 07:00 at 07:30 skips the reminder and sends one late alert at 08:00", async () => {
    const f = await reminderFixture();
    f.at("07:30");
    await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:31");
    expect(f.events).toEqual([]);
    f.tick("08:00");
    f.tick("08:01");
    expect(f.events).toEqual([{ kind: "late", slotTime: "07:00" }]);
  });

  test("moving a reminded 07:00 slot to 09:00 at 07:10 sends at 09:00 and 10:00", async () => {
    const f = await reminderFixture();
    const chore = await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.at("07:10");
    await f.patched(chore.id, { slots: [{ id: chore.slots[0].id, time: "09:00" }] });
    f.tick("08:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.tick("09:00");
    expect(f.events).toEqual([
      { kind: "reminder", slotTime: "07:00" },
      { kind: "reminder", slotTime: "09:00" },
    ]);
    f.tick("10:00");
    f.tick("10:01");
    expect(f.events).toEqual([
      { kind: "reminder", slotTime: "07:00" },
      { kind: "reminder", slotTime: "09:00" },
      { kind: "late", slotTime: "09:00" },
    ]);
  });

  test("moving 07:00 to 06:00 at 07:10 sends nothing more that day", async () => {
    const f = await reminderFixture();
    const chore = await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.at("07:10");
    await f.patched(chore.id, { slots: [{ id: chore.slots[0].id, time: "06:00" }] });
    f.tick("07:11");
    f.tick("08:00");
    f.tick("21:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
  });

  test("pausing at 07:30 after the reminder suppresses the 08:00 late alert", async () => {
    const f = await reminderFixture();
    const chore = await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.at("07:30");
    await f.patched(chore.id, { paused: true });
    f.tick("08:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
  });

  test("pausing at 07:30 and resuming at 07:50 preserves the 08:00 late alert", async () => {
    const f = await reminderFixture();
    const chore = await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.at("07:30");
    await f.patched(chore.id, { paused: true });
    f.at("07:50");
    await f.patched(chore.id, { paused: false });
    f.tick("07:51");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.tick("08:00");
    f.tick("08:01");
    expect(f.events).toEqual([
      { kind: "reminder", slotTime: "07:00" },
      { kind: "late", slotTime: "07:00" },
    ]);
  });

  test("pausing at 07:30 and resuming at 08:10 sends nothing more that day", async () => {
    const f = await reminderFixture();
    const chore = await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.at("07:30");
    await f.patched(chore.id, { paused: true });
    // No tick while paused: resume must account for the late time passing itself.
    f.at("08:10");
    await f.patched(chore.id, { paused: false });
    f.tick("08:11");
    f.tick("21:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
  });

  test("deleting at 07:30 removes today's unmarked row and suppresses the 08:00 late alert", async () => {
    const f = await reminderFixture();
    const chore = await f.created({ ...DAILY, slots: [{ time: "07:00" }] });
    f.tick("07:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    f.at("07:30");
    expect((await f.remove(chore.id)).status).toBe(204);
    expect(f.sql("SELECT date, slotId, time FROM slotDay WHERE date = '2026-09-27'")).toEqual([]);
    f.tick("08:00");
    expect(f.events).toEqual([{ kind: "reminder", slotTime: "07:00" }]);
    expect(f.sql("SELECT date, slotId, time FROM slotDay WHERE date = '2026-09-27'")).toEqual([]);
  });
});
