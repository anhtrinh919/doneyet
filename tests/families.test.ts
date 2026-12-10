import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pushTargets } from "../src/db";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: { stop(close?: boolean): Promise<void> }[] = [];

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

const vn = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const DAY1 = "2026-10-17";
const DAY2 = "2026-10-18";
const DAY3 = "2026-10-19";

type Who = { memberId: number; cookie: string };

/** Family A (Smiths: Papa owner, Mama) starts on DAY1 with a 07:00 chore; family B (Nhà Lan: Lan) starts from an invite on DAY2. */
async function fixture() {
  setNowOverride(vn(DAY1, "08:00"));
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-families-"));
  directories.push(dataDir);
  const keyA = new URL(runSetup(dataDir, "Smiths").link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true, pingMs: 50, push: { retryDelayMs: 50, timeoutMs: 500 } });
  servers.push(server);

  const send = (method: string, path: string, cookie?: string, body?: unknown) => fetch(new URL(path, server.url), {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const sql = (query: string, ...values: (string | number | null)[]) => {
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try {
      return db.query(query).all(...values) as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };
  async function identity(response: Response): Promise<Who> {
    expect(response.status).toBe(201);
    const { member } = await response.json();
    return { memberId: member.id, cookie: response.headers.get("set-cookie")!.split(";")[0]! };
  }
  const person = { color: "#F4C6D3", emoji: "🌸", language: "vi" };
  const join_ = async (key: string, name: string, cookie?: string) =>
    identity(await send("POST", `/api/families/${key}/members`, cookie, { name, ...person }));
  const today = async (who: Who) => {
    const response = await send("GET", "/api/today", who.cookie);
    expect(response.status).toBe(200);
    return response.json();
  };
  const setNow = (date: string, time: string) => send("PUT", "/__test/now", undefined, { now: vn(date, time) });
  const invite = async (by: Who) => {
    const response = await send("POST", "/api/invites", by.cookie);
    expect(response.status).toBe(201);
    return (await response.json()).code as string;
  };
  const start = (code: string, body: Record<string, unknown> = {}, cookie?: string) =>
    send("POST", `/api/invites/${code}`, cookie, { familyName: "Nhà Lan", name: "Lan", ...person, ...body });

  const papa = await join_(keyA, "Papa");
  const mama = await join_(keyA, "Mama");
  const added = await send("POST", "/api/chores", papa.cookie, {
    name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, slots: [{ time: "07:00" }],
  });
  expect(added.status).toBe(201);
  const choreA = (await added.json()).chore as { id: number; slots: { id: number }[] };

  await setNow(DAY2, "08:00");
  const lan = await identity(await start(await invite(papa)));
  const todayB = await today(lan);
  const keyB = todayB.familyKey as string;
  const choreB = todayB.chores[0] as { id: number; slots: { id: number }[] };

  return {
    dataDir, server, send, sql, join_, today, setNow, invite, start, identity,
    keyA, keyB, papa, mama, lan, choreA: { id: choreA.id, slotId: choreA.slots[0]!.id }, choreB: { id: choreB.id, slotId: choreB.slots[0]!.id },
  };
}

/** Opens /api/events; each call of the result gives the next "changed" frame, or "silence" after 300 ms. */
async function liveStream(url: URL, who: Who) {
  const response = await fetch(new URL("/api/events", url), { headers: { Cookie: who.cookie } });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  expect(decoder.decode((await reader.read()).value)).toBe(": open\n\n");
  // A read that lost the race stays pending, so the next frame is not lost.
  let pending: Promise<string> | null = null;
  const next = async (until = performance.now() + 300): Promise<string> => {
    pending ??= reader.read().then(({ value }) => decoder.decode(value));
    const frame = await Promise.race([pending, Bun.sleep(Math.max(0, until - performance.now())).then(() => "silence")]);
    if (frame === "silence") return frame;
    pending = null;
    // Pings reach every family; only "changed" frames matter here.
    return frame.replaceAll(": ping\n\n", "") || next(until);
  };
  return () => next();
}

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect((await response.json()).error.code).toBe(code);
}

describe("family B's owner using family A's ids", () => {
  test("marks, chores, skips, mutes and History by chore all read as missing", async () => {
    const f = await fixture();
    const { lan, choreA } = f;
    expect((await f.send("PUT", `/api/marks/${DAY2}/${choreA.slotId}`, f.mama.cookie)).status).toBe(201);

    await error(await f.send("PUT", `/api/marks/${DAY2}/${choreA.slotId}`, lan.cookie), 404, "SLOT_NOT_FOUND");
    await error(await f.send("DELETE", `/api/marks/${DAY2}/${choreA.slotId}`, lan.cookie), 404, "SLOT_NOT_FOUND");
    await error(await f.send("PATCH", `/api/chores/${choreA.id}`, lan.cookie, { name: "Mine" }), 404, "CHORE_NOT_FOUND");
    await error(await f.send("DELETE", `/api/chores/${choreA.id}`, lan.cookie), 404, "CHORE_NOT_FOUND");
    await error(await f.send("PUT", `/api/chores/${choreA.id}/skip`, lan.cookie), 404, "CHORE_NOT_FOUND");
    await error(await f.send("DELETE", `/api/chores/${choreA.id}/skip`, lan.cookie), 404, "CHORE_NOT_FOUND");
    await error(await f.send("PUT", `/api/members/current/muted-chores/${choreA.id}`, lan.cookie), 404, "CHORE_NOT_FOUND");
    await error(await f.send("DELETE", `/api/members/current/muted-chores/${choreA.id}`, lan.cookie), 404, "CHORE_NOT_FOUND");
    await error(await f.send("GET", `/api/history?choreId=${choreA.id}`, lan.cookie), 404, "CHORE_NOT_FOUND");

    expect(f.sql("SELECT memberId FROM mark")).toEqual([{ memberId: f.mama.memberId }]);
    expect(f.sql("SELECT name, deletedAt FROM chore WHERE id = ?", choreA.id)).toEqual([{ name: "Cho chó ăn", deletedAt: null }]);
    expect(f.sql("SELECT count(*) AS n FROM skip UNION ALL SELECT count(*) FROM mute")).toEqual([{ n: 0 }, { n: 0 }]);
  });

  test("member role, edit and remove read as missing, even for A's owner", async () => {
    const f = await fixture();
    for (const target of [f.mama, f.papa]) {
      await error(await f.send("PATCH", `/api/members/${target.memberId}`, f.lan.cookie, { role: "manager" }), 404, "MEMBER_NOT_FOUND");
      await error(await f.send("PATCH", `/api/members/${target.memberId}`, f.lan.cookie, { role: "member" }), 404, "MEMBER_NOT_FOUND");
      await error(await f.send("PATCH", `/api/members/${target.memberId}`, f.lan.cookie, { name: "Mine" }), 404, "MEMBER_NOT_FOUND");
      await error(await f.send("DELETE", `/api/members/${target.memberId}`, f.lan.cookie), 404, "MEMBER_NOT_FOUND");
    }
    expect(f.sql("SELECT id, name, role, removedAt FROM member WHERE familyId = 1 ORDER BY id")).toEqual([
      { id: f.papa.memberId, name: "Papa", role: "manager", removedAt: null },
      { id: f.mama.memberId, name: "Mama", role: "member", removedAt: null },
    ]);
  });

  test("B's link never hands out A's member, live or removed", async () => {
    const f = await fixture();
    const devices = () => f.sql("SELECT count(*) AS n FROM device")[0]!.n;
    const before = devices();
    await error(await f.send("POST", `/api/families/${f.keyB}/devices`, undefined, { memberId: f.mama.memberId }), 404, "MEMBER_NOT_FOUND");
    expect((await f.send("DELETE", `/api/members/${f.mama.memberId}`, f.papa.cookie)).status).toBe(204);
    await error(await f.send("POST", `/api/families/${f.keyB}/devices`, undefined, { memberId: f.mama.memberId }), 404, "MEMBER_NOT_FOUND");
    expect(devices()).toBe(before - 1);

    // Typing A's removed member's name on B's link makes a new person in B.
    const bMama = await f.join_(f.keyB, "Mama");
    expect(bMama.memberId).not.toBe(f.mama.memberId);
    expect(f.sql("SELECT familyId, removedAt IS NOT NULL AS removed FROM member WHERE id = ?", f.mama.memberId)).toEqual([{ familyId: 1, removed: 1 }]);
    expect(f.sql("SELECT familyId FROM member WHERE id = ?", bMama.memberId)).toEqual([{ familyId: 2 }]);
  });
});

describe("each family sees only its own", () => {
  test("Today holds only the caller's family, with its name", async () => {
    const f = await fixture();
    const a = await f.today(f.papa);
    const b = await f.today(f.lan);
    expect(a.familyName).toBe("Smiths");
    expect(b.familyName).toBe("Nhà Lan");
    expect(a.chores.map(({ id }: { id: number }) => id)).toEqual([f.choreA.id]);
    expect(b.chores.map(({ id }: { id: number }) => id)).toEqual([f.choreB.id]);
    expect(a.members.map(({ id }: { id: number }) => id)).toEqual([f.papa.memberId, f.mama.memberId]);
    expect(b.members.map(({ id }: { id: number }) => id)).toEqual([f.lan.memberId]);
    expect(a.familyKey).toBe(f.keyA);
    expect(b.ownerMemberId).toBe(f.lan.memberId);
    expect([a.me.canInviteFamily, b.me.canInviteFamily, (await f.today(f.mama)).me.canInviteFamily]).toEqual([true, false, false]);
  });

  test("the join list shows only that family, with its name", async () => {
    const f = await fixture();
    const response = await f.send("GET", `/api/families/${f.keyB}/members`);
    expect(await response.json()).toEqual({
      familyName: "Nhà Lan",
      members: [{ id: f.lan.memberId, name: "Lan", color: "#F4C6D3", emoji: "🌸" }],
    });
  });

  test("History holds only the viewer's family and starts on its first day", async () => {
    const f = await fixture();
    await f.setNow(DAY3, "08:00");
    const a = await (await f.send("GET", "/api/history", f.papa.cookie)).json();
    const b = await (await f.send("GET", "/api/history", f.lan.cookie)).json();
    expect(a.startDate).toBe(DAY1);
    expect(b.startDate).toBe(DAY2);
    expect(a.chores.map(({ id }: { id: number }) => id)).toEqual([f.choreA.id]);
    expect(b.chores.map(({ id }: { id: number }) => id)).toEqual([f.choreB.id]);
    expect(a.days.map(({ date, lines }: { date: string; lines: { choreId: number }[] }) => [date, lines.map(({ choreId }) => choreId)]))
      .toEqual([[DAY2, [f.choreA.id]], [DAY1, [f.choreA.id]]]);
    expect(b.days.map(({ date, lines }: { date: string; lines: { choreId: number }[] }) => [date, lines.map(({ choreId }) => choreId)]))
      .toEqual([[DAY2, [f.choreB.id]]]);
    // A family that did not exist yet got no row for that day.
    expect(f.sql("SELECT date FROM slotDay WHERE slotId = ? ORDER BY date", f.choreB.slotId)).toEqual([{ date: DAY2 }, { date: DAY3 }]);
  });

  test("a family started mid-day treats its 07:00 sample like a chore added mid-day", async () => {
    const f = await fixture();
    expect(f.sql("SELECT reminder, late, lateStart FROM slotDay WHERE slotId = ? AND date = ?", f.choreB.slotId, DAY2))
      .toEqual([{ reminder: "skipped", late: "skipped", lateStart: 1 }]);
  });

  test("the live stream of one family hears nothing from another", async () => {
    const f = await fixture();
    const open = (who: Who) => liveStream(f.server.url, who);
    const mamaNext = await open(f.mama);
    const lanNext = await open(f.lan);
    expect((await f.send("PUT", `/api/marks/${DAY2}/${f.choreA.slotId}`, f.papa.cookie)).status).toBe(201);
    expect(await mamaNext()).toBe("event: changed\ndata: {}\n\n");
    expect(await lanNext()).toBe("silence");
    expect((await f.send("PUT", `/api/marks/${DAY2}/${f.choreB.slotId}`, f.lan.cookie)).status).toBe(201);
    expect(await lanNext()).toBe("event: changed\ndata: {}\n\n");
    expect(await mamaNext()).toBe("silence");
  });
});

describe("alerts stay inside the family", () => {
  /** A push service that only counts the requests each device gets. */
  async function pushService() {
    const counts = new Map<string, number>();
    const service = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const device = new URL(request.url).pathname.slice(1);
        counts.set(device, (counts.get(device) ?? 0) + 1);
        return new Response(null, { status: 201 });
      },
    });
    servers.push({ stop: async () => { service.stop(true); } });
    const subscription = async (device: string) => {
      const keyPair = await crypto.webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
      return {
        endpoint: new URL(`/${device}`, service.url).toString(),
        keys: {
          p256dh: Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey)).toString("base64url"),
          auth: Buffer.from(crypto.webcrypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
        },
      };
    };
    return { counts, subscription };
  }

  test("marks and reminders reach only the chore's own family", async () => {
    const f = await fixture();
    const push = await pushService();
    for (const [name, who] of [["papa", f.papa], ["mama", f.mama], ["lan", f.lan]] as const) {
      expect((await f.send("PUT", "/api/devices/current/push-subscription", who.cookie, await push.subscription(name))).status).toBe(204);
    }
    const db = new Database(join(f.dataDir, "toggle.sqlite"));
    try {
      const ids = (choreId: number) => pushTargets(db, null, choreId).map(({ memberId }) => memberId);
      expect(ids(f.choreA.id)).toEqual([f.papa.memberId, f.mama.memberId]);
      expect(ids(f.choreB.id)).toEqual([f.lan.memberId]);
      const keys = db.query<{ vapidPublicKey: string }, []>("SELECT DISTINCT vapidPublicKey FROM family").all();
      expect(keys).toHaveLength(1);
      expect(pushTargets(db, null, f.choreB.id)[0]!.vapidPublicKey).toBe(keys[0]!.vapidPublicKey);
    } finally {
      db.close();
    }

    expect((await f.send("PUT", `/api/marks/${DAY2}/${f.choreA.slotId}`, f.mama.cookie)).status).toBe(201);
    expect((await f.send("PUT", `/api/marks/${DAY2}/${f.choreB.slotId}`, f.lan.cookie)).status).toBe(201);
    await Bun.sleep(20);
    await f.server.pusher.idle();
    expect(Object.fromEntries(push.counts)).toEqual({ papa: 1 });

    // Next morning at 07:00 both families' chores remind, each to its own phones.
    push.counts.clear();
    await f.setNow(DAY3, "07:00");
    await f.server.pusher.idle();
    expect(Object.fromEntries(push.counts)).toEqual({ papa: 1, mama: 1, lan: 1 });
  });
});

describe("new-family invites", () => {
  test("only Smiths's owner makes one", async () => {
    const f = await fixture();
    await error(await f.send("POST", "/api/invites", f.mama.cookie), 403, "NOT_OWNER");
    await error(await f.send("POST", "/api/invites", f.lan.cookie), 403, "NOT_OWNER");
    await error(await f.send("POST", "/api/invites"), 401, "NO_ACCESS");
    const code = await f.invite(f.papa);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  test("a family started from an invite keeps the phone's zone", async () => {
    const f = await fixture();
    const started = await f.identity(await f.start(await f.invite(f.papa), { familyName: "Nhà Sydney", name: "Hà", timeZone: "Australia/Sydney" }));
    expect((await f.today(started)).timeZone).toBe("Australia/Sydney");
    expect(f.sql("SELECT timeZone FROM family WHERE name = 'Nhà Sydney'")).toEqual([{ timeZone: "Australia/Sydney" }]);
  });

  test("an unknown code is invalid; a used one says so", async () => {
    const f = await fixture();
    await error(await f.send("GET", "/api/invites/nope"), 404, "LINK_INVALID");
    await error(await f.start("nope"), 404, "LINK_INVALID");
    const code = await f.invite(f.papa);
    expect((await f.send("GET", `/api/invites/${code}`)).status).toBe(200);
    expect((await f.start(code, { familyName: "Nhà Hà", name: "Hà" })).status).toBe(201);
    await error(await f.send("GET", `/api/invites/${code}`), 409, "INVITE_USED");
    await error(await f.start(code, { familyName: "Nhà Khác", name: "Khác" }), 409, "INVITE_USED");
    expect(f.sql("SELECT name FROM family ORDER BY id")).toEqual([{ name: "Smiths" }, { name: "Nhà Lan" }, { name: "Nhà Hà" }]);
  });

  test("a bad form leaves the invite unused", async () => {
    const f = await fixture();
    const code = await f.invite(f.papa);
    await error(await f.start(code, { familyName: "  " }), 422, "FAMILY_NAME_EMPTY");
    await error(await f.start(code, { familyName: "x".repeat(41) }), 422, "FAMILY_NAME_TOO_LONG");
    await error(await f.start(code, { color: "red" }), 422, "COLOR_INVALID");
    expect((await f.start(code, { familyName: ` ${"x".repeat(40)} `, name: "Hà" })).status).toBe(201);
    expect(f.sql("SELECT name FROM family WHERE id = 3")).toEqual([{ name: "x".repeat(40) }]);
  });

  test("two uses at once: exactly one starts a family", async () => {
    const f = await fixture();
    const code = await f.invite(f.papa);
    const replies = await Promise.all([f.start(code, { name: "Một" }), f.start(code, { name: "Hai" })]);
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(f.sql("SELECT count(*) AS n FROM family")).toEqual([{ n: 3 }]);
  });

  test("the starter owns the new family and can't be demoted or removed", async () => {
    const f = await fixture();
    const b = await f.today(f.lan);
    expect(b.me.role).toBe("manager");
    expect(b.ownerMemberId).toBe(f.lan.memberId);
    const hoa = await f.join_(f.keyB, "Hoa");
    expect((await f.send("PATCH", `/api/members/${hoa.memberId}`, f.lan.cookie, { role: "manager" })).status).toBe(200);
    await error(await f.send("PATCH", `/api/members/${f.lan.memberId}`, hoa.cookie, { role: "member" }), 409, "OWNER_LOCKED");
    await error(await f.send("DELETE", `/api/members/${f.lan.memberId}`, hoa.cookie), 409, "OWNER_LOCKED");
    // Smiths's owner stays locked too.
    expect((await f.send("PATCH", `/api/members/${f.mama.memberId}`, f.papa.cookie, { role: "manager" })).status).toBe(200);
    await error(await f.send("DELETE", `/api/members/${f.papa.memberId}`, f.mama.cookie), 409, "OWNER_LOCKED");
  });

  test("the sample chore follows the starter's language", async () => {
    const f = await fixture();
    const vi = (await f.today(f.lan)).chores;
    expect(vi.map(({ name, emoji, schedule, slots, createdBy, private: hidden }: Record<string, unknown>) => ({ name, emoji, schedule, times: (slots as { time: string }[]).map(({ time }) => time), createdBy, hidden })))
      .toEqual([{ name: "Tưới cây", emoji: "🪴", schedule: { kind: "daily" }, times: ["07:00"], createdBy: f.lan.memberId, hidden: false }]);
    const ann = await f.identity(await f.start(await f.invite(f.papa), { familyName: "Ann's", name: "Ann", language: "en" }));
    const en = (await f.today(ann)).chores;
    expect(en.map(({ name, slots }: { name: string; slots: { time: string }[] }) => [name, slots.map(({ time }) => time)])).toEqual([["Water the plants", ["07:00"]]]);
  });
});

describe("live updates for a private chore", () => {
  test("reach only its owner's phones; turning it shared or private reaches everyone", async () => {
    const f = await fixture();
    const changed = "event: changed\ndata: {}\n\n";
    const mamaNext = await liveStream(f.server.url, f.mama);
    const papaNext = await liveStream(f.server.url, f.papa);
    const heard = async () => [await mamaNext(), await papaNext()];
    const onlyMama = [changed, "silence"];
    const both = [changed, changed];

    const created = await f.send("POST", "/api/chores", f.mama.cookie, {
      name: "Nhật ký", emoji: "📓", schedule: { kind: "daily" }, slots: [{ time: "21:00" }], private: true,
    });
    expect(created.status).toBe(201);
    const chore = (await created.json()).chore as { id: number; slots: { id: number }[] };
    expect(await heard()).toEqual(onlyMama);

    const steps: [string, string, unknown, string[]][] = [
      ["PUT", `/api/marks/${DAY2}/${chore.slots[0]!.id}`, undefined, onlyMama],
      ["DELETE", `/api/marks/${DAY2}/${chore.slots[0]!.id}`, undefined, onlyMama],
      ["PUT", `/api/chores/${chore.id}/skip`, undefined, onlyMama],
      ["DELETE", `/api/chores/${chore.id}/skip`, undefined, onlyMama],
      ["PATCH", `/api/chores/${chore.id}`, { name: "Sổ" }, onlyMama],
      // The editor always sends private; an unchanged value stays quiet for others.
      ["PATCH", `/api/chores/${chore.id}`, { name: "Sổ 2", private: true }, onlyMama],
      ["PATCH", `/api/chores/${chore.id}`, { private: false }, both],
      ["PATCH", `/api/chores/${chore.id}`, { private: true }, both],
      ["DELETE", `/api/chores/${chore.id}`, undefined, onlyMama],
      // A mute changes one person's view only, even on a shared chore.
      ["PUT", `/api/members/current/muted-chores/${f.choreA.id}`, undefined, onlyMama],
    ];
    for (const [method, path, body, expected] of steps) {
      expect((await f.send(method, path, f.mama.cookie, body)).ok).toBe(true);
      expect([method, path, await heard()]).toEqual([method, path, expected]);
    }
  });
});

describe("switching a phone to another family", () => {
  test("joining another family's link drops the phone's old device, so A stops alerting it", async () => {
    const f = await fixture();
    const before = f.sql("SELECT id FROM device WHERE memberId = ?", f.mama.memberId);
    expect(before).toHaveLength(1);
    const switched = await f.join_(f.keyB, "Mama", f.mama.cookie);
    expect(f.sql("SELECT id FROM device WHERE memberId = ?", f.mama.memberId)).toEqual([]);
    await error(await f.send("GET", "/api/today", f.mama.cookie), 401, "NO_ACCESS");
    expect((await f.today(switched)).familyName).toBe("Nhà Lan");
    // It was Mama's last phone in A, so she leaves A's list too.
    expect(f.sql("SELECT removedAt FROM member WHERE id = ?", f.mama.memberId)).toEqual([{ removedAt: vn(DAY2, "08:00") }]);
    expect((await f.today(f.papa)).members.find(({ id }: { id: number }) => id === f.mama.memberId).removed).toBe(true);
    const db = new Database(join(f.dataDir, "toggle.sqlite"));
    try {
      expect(pushTargets(db, null, f.choreA.id).map(({ id }) => id)).not.toContain(before[0]!.id as number);
    } finally {
      db.close();
    }
  });

  test("a person with another phone still in the old family stays in it", async () => {
    const f = await fixture();
    const second = await f.identity(await f.send("POST", `/api/families/${f.keyA}/devices`, undefined, { memberId: f.mama.memberId }));
    await f.join_(f.keyB, "Mama", f.mama.cookie);
    expect(f.sql("SELECT removedAt FROM member WHERE id = ?", f.mama.memberId)).toEqual([{ removedAt: null }]);
    expect((await f.today(second)).me.memberId).toBe(f.mama.memberId);
  });

  test("rejoining the same family with a new name keeps the old person", async () => {
    const f = await fixture();
    await f.join_(f.keyA, "Mama 2", f.mama.cookie);
    expect(f.sql("SELECT removedAt FROM member WHERE id = ?", f.mama.memberId)).toEqual([{ removedAt: null }]);
  });

  test("picking a name on another family's link, or starting a family, drops the old device too", async () => {
    const f = await fixture();
    const hoa = await f.join_(f.keyB, "Hoa");
    const picked = await f.identity(await f.send("POST", `/api/families/${f.keyB}/devices`, f.papa.cookie, { memberId: hoa.memberId }));
    await error(await f.send("GET", "/api/today", f.papa.cookie), 401, "NO_ACCESS");
    expect((await f.today(picked)).me.memberId).toBe(hoa.memberId);

    // Papa owns A, so he stays in it with no phone.
    expect(f.sql("SELECT removedAt, role FROM member WHERE id = ?", f.papa.memberId)).toEqual([{ removedAt: null, role: "manager" }]);

    const papaAgain = await f.identity(await f.send("POST", `/api/families/${f.keyA}/devices`, undefined, { memberId: f.papa.memberId }));
    const code = await f.invite(papaAgain);
    const started = await f.identity(await f.start(code, { familyName: "Nhà Mới", name: "Hoa" }, picked.cookie));
    await error(await f.send("GET", "/api/today", picked.cookie), 401, "NO_ACCESS");
    expect((await f.today(started)).familyName).toBe("Nhà Mới");
  });
});
