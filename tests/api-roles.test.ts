import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

type Who = { memberId: number; cookie: string };

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-roles-"));
  directories.push(dataDir);
  const firstKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true });
  servers.push(server);

  const send = (method: string, path: string, cookie?: string, body?: unknown, stream?: ReadableStream) =>
    fetch(new URL(path, server.url), {
      method,
      headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      body: stream ?? (body === undefined ? undefined : JSON.stringify(body)),
      ...(stream ? { duplex: "half" } : {}),
    } as RequestInit);
  const sql = (query: string, ...values: (string | number | null)[]) => {
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try {
      return db.query(query).all(...values);
    } finally {
      db.close();
    }
  };
  async function identity(response: Response): Promise<Who & { name: string }> {
    expect(response.status).toBe(201);
    const { member } = await response.json();
    return { memberId: member.id, name: member.name, cookie: response.headers.get("set-cookie")!.split(";")[0]! };
  }
  const join_ = async (name: string, key = firstKey) => identity(await send("POST", `/api/families/${key}/members`, undefined, {
    name, color: "#F4C6D3", emoji: "🌸", language: "vi",
  }));
  const device = async (memberId: number, key = firstKey) =>
    identity(await send("POST", `/api/families/${key}/devices`, undefined, { memberId }));
  const today = async (who: Who) => {
    const response = await send("GET", "/api/today", who.cookie);
    expect(response.status).toBe(200);
    return response.json();
  };
  const setRole = (by: Who, target: Who, role: unknown) => send("PATCH", `/api/members/${target.memberId}`, by.cookie, { role });
  const remove = (by: Who, targetId: number) => send("DELETE", `/api/members/${targetId}`, by.cookie);

  return { firstKey, send, sql, join_, device, today, setRole, remove };
}

/** A JSON body whose last bytes wait until `release()`, to act mid-upload. */
function heldBody(value: unknown) {
  const text = JSON.stringify(value);
  const encoder = new TextEncoder();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const sending = new Promise<void>((resolve) => { started = resolve; });
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(text.slice(0, 1)));
      started();
      await gate;
      controller.enqueue(encoder.encode(text.slice(1)));
      controller.close();
    },
  });
  return { stream, sending, release };
}

async function error(response: Response, status: number, code: string, field: string | null) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, field } });
}

async function family() {
  const f = fixture();
  const a = await f.join_("An");
  const b = await f.join_("Bình");
  const c = await f.join_("Chi");
  return { ...f, a, b, c };
}

describe("owner on first join", () => {
  test("the first joiner owns the family and manages; later joiners are members", async () => {
    const f = await family();
    const body = await f.today(f.a);
    expect(body.ownerMemberId).toBe(f.a.memberId);
    expect(body.me.role).toBe("manager");
    expect((await f.today(f.b)).me.role).toBe("member");
    expect((await f.today(f.c)).me.role).toBe("member");
  });
});

describe("PATCH /api/members/:memberId role", () => {
  test("a manager promotes; promoting again is still 200", async () => {
    const f = await family();
    for (let i = 0; i < 2; i += 1) {
      const response = await f.setRole(f.a, f.b, "manager");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        member: { id: f.b.memberId, name: "Bình", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "manager" },
      });
    }
  });

  test("the owner stays a manager", async () => {
    const f = await family();
    expect((await f.setRole(f.a, f.b, "manager")).status).toBe(200);
    await error(await f.setRole(f.b, f.a, "member"), 409, "OWNER_LOCKED", "memberId");
  });

  test("a member cannot change roles, even their own", async () => {
    const f = await family();
    await error(await f.setRole(f.c, f.c, "manager"), 403, "NOT_MANAGER", "role");
    expect((await f.today(f.c)).me.role).toBe("member");
  });

  test("an unknown role is 422", async () => {
    const f = await family();
    await error(await f.setRole(f.a, f.b, "boss"), 422, "ROLE_INVALID", "role");
  });

  test("self fields for someone else are still NOT_YOU", async () => {
    const f = await family();
    await error(await f.send("PATCH", `/api/members/${f.b.memberId}`, f.a.cookie, { role: "manager", name: "X" }), 403, "NOT_YOU", "memberId");
  });

  test("a rejected name rolls back the role change sent with it", async () => {
    const f = await family();
    expect((await f.setRole(f.a, f.b, "manager")).status).toBe(200);
    await error(await f.send("PATCH", `/api/members/${f.b.memberId}`, f.b.cookie, { role: "member", name: "Chi" }), 409, "NAME_TAKEN", "name");
    expect((await f.today(f.b)).me.role).toBe("manager");
  });

  test("without an owner, the only manager cannot demote themselves", async () => {
    const f = await family();
    f.sql("UPDATE family SET ownerMemberId = NULL WHERE id = 1");
    await error(await f.setRole(f.a, f.a, "member"), 409, "LAST_MANAGER", "memberId");
    expect((await f.today(f.a)).me.role).toBe("manager");
  });

  test("removed members are 404", async () => {
    const f = await family();
    expect((await f.remove(f.a, f.c.memberId)).status).toBe(204);
    await error(await f.setRole(f.a, f.c, "manager"), 404, "MEMBER_NOT_FOUND", "memberId");
  });

  test("two managers demoting each other at once: one wins, the other is no longer a manager", async () => {
    const f = await family();
    const d = await f.join_("Dũng");
    expect((await f.setRole(f.a, f.b, "manager")).status).toBe(200);
    expect((await f.setRole(f.a, d, "manager")).status).toBe(200);

    const [bOnD, dOnB] = await Promise.all([f.setRole(f.b, d, "member"), f.setRole(d, f.b, "member")]);
    const replies = await Promise.all([bOnD, dOnB].map(async (r) => ({ status: r.status, body: await r.json() })));
    expect(replies.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(replies.find((r) => r.status === 403)!.body).toEqual({ error: { code: "NOT_MANAGER", field: "role" } });

    const roles = f.sql("SELECT role FROM member WHERE id IN (?, ?)", f.b.memberId, d.memberId) as { role: string }[];
    expect(roles.filter((r) => r.role === "manager")).toHaveLength(1);
  });
});

describe("DELETE /api/members/:memberId", () => {
  test("removes a member, cuts every device, and repeats as a no-op", async () => {
    const f = await family();
    const cSecond = await f.device(f.c.memberId);
    const response = await f.remove(f.a, f.c.memberId);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");

    for (const cookie of [f.c.cookie, cSecond.cookie]) {
      await error(await f.send("GET", "/api/today", cookie), 401, "NO_ACCESS", null);
    }
    expect(f.sql("SELECT id FROM device WHERE memberId = ?", f.c.memberId)).toEqual([]);
    const [row] = f.sql("SELECT role, removedAt FROM member WHERE id = ?", f.c.memberId) as { role: string; removedAt: number }[];
    expect(row!.role).toBe("member");
    expect(row!.removedAt).toBeNumber();

    expect((await f.remove(f.a, f.c.memberId)).status).toBe(204);
    const [again] = f.sql("SELECT removedAt FROM member WHERE id = ?", f.c.memberId) as { removedAt: number }[];
    expect(again!.removedAt).toBe(row!.removedAt);
  });

  test("a removed manager loses the manager role", async () => {
    const f = await family();
    expect((await f.setRole(f.a, f.b, "manager")).status).toBe(200);
    expect((await f.remove(f.a, f.b.memberId)).status).toBe(204);
    expect(f.sql("SELECT role FROM member WHERE id = ?", f.b.memberId)).toEqual([{ role: "member" }]);
  });

  test("refuses self, owner, members, and unknown ids", async () => {
    const f = await family();
    expect((await f.setRole(f.a, f.b, "manager")).status).toBe(200);
    await error(await f.remove(f.a, f.a.memberId), 409, "CANNOT_REMOVE_SELF", "memberId");
    await error(await f.remove(f.b, f.a.memberId), 409, "OWNER_LOCKED", "memberId");
    await error(await f.remove(f.c, f.b.memberId), 403, "NOT_MANAGER", null);
    await error(await f.remove(f.a, 999), 404, "MEMBER_NOT_FOUND", "memberId");
    await error(await f.send("DELETE", "/api/members/abc", f.a.cookie), 404, "MEMBER_NOT_FOUND", "memberId");
    await error(await f.send("DELETE", `/api/members/${f.b.memberId}`), 401, "NO_ACCESS", null);
    expect(f.sql("SELECT count(*) AS n FROM member WHERE removedAt IS NOT NULL")).toEqual([{ n: 0 }]);
  });

  test("a member removed while their request uploads gets 401", async () => {
    const f = await family();
    expect((await f.setRole(f.a, f.b, "manager")).status).toBe(200);
    const held = heldBody({ role: "manager" });
    const pending = f.send("PATCH", `/api/members/${f.c.memberId}`, f.b.cookie, undefined, held.stream);
    await held.sending;
    await Bun.sleep(0);
    expect((await f.remove(f.a, f.b.memberId)).status).toBe(204);
    held.release();
    await error(await pending, 401, "NO_ACCESS", null);
    expect(f.sql("SELECT role FROM member WHERE id = ?", f.c.memberId)).toEqual([{ role: "member" }]);
  });

  test("a removed member's plain PATCH gets 401", async () => {
    const f = await family();
    expect((await f.remove(f.a, f.b.memberId)).status).toBe(204);
    await error(await f.setRole(f.b, f.c, "manager"), 401, "NO_ACCESS", null);
  });

  test("the join list still shows the removed member", async () => {
    const f = await family();
    expect((await f.remove(f.a, f.c.memberId)).status).toBe(204);
    const response = await f.send("GET", `/api/families/${f.firstKey}/members`);
    const { members } = await response.json();
    expect(members.map((m: { id: number }) => m.id)).toEqual([f.a.memberId, f.b.memberId, f.c.memberId]);
  });
});

describe("rejoin after removal", () => {
  test("typing the old name in another case brings back the same member as a member", async () => {
    const f = await family();
    expect((await f.setRole(f.a, f.c, "manager")).status).toBe(200);
    expect((await f.remove(f.a, f.c.memberId)).status).toBe(204);

    const back = await f.join_("chi");
    expect(back.memberId).toBe(f.c.memberId);
    expect(back.name).toBe("Chi");
    const other = await f.device(f.c.memberId);
    expect(other.memberId).toBe(f.c.memberId);

    const body = await f.today(back);
    expect(body.me.role).toBe("member");
    expect(body.members.find((m: { id: number }) => m.id === f.c.memberId)).toEqual({
      id: f.c.memberId, name: "Chi", color: "#F4C6D3", emoji: "🌸", role: "member", removed: false, alertsOff: true,
    });
  });

  test("picking a removed member by id brings them back", async () => {
    const f = await family();
    expect((await f.remove(f.a, f.c.memberId)).status).toBe(204);
    const back = await f.device(f.c.memberId);
    const body = await f.today(back);
    expect(body.me).toMatchObject({ memberId: f.c.memberId, role: "member" });
    expect(body.members.find((m: { id: number }) => m.id === f.c.memberId).removed).toBe(false);
  });

  test("removing pauses their private chores, not their shared ones; back, they still show paused", async () => {
    const f = await family();
    const create = async (extra: object) => {
      const response = await f.send("POST", "/api/chores", f.c.cookie, {
        name: "Nhật ký", emoji: "📓", schedule: { kind: "daily" }, slots: [{ time: "21:00" }], ...extra,
      });
      expect(response.status).toBe(201);
      return (await response.json()).chore.id as number;
    };
    const mine = await create({ private: true });
    const shared = await create({ name: "Đổ rác", slots: [{ time: "20:00" }] });
    expect((await f.remove(f.a, f.c.memberId)).status).toBe(204);
    expect(f.sql("SELECT id, paused, pausedUntil FROM chore ORDER BY id")).toEqual([
      { id: mine, paused: 1, pausedUntil: null },
      { id: shared, paused: 0, pausedUntil: null },
    ]);

    const back = await f.device(f.c.memberId);
    const chores = (await f.today(back)).chores as { id: number; pause: unknown }[];
    expect(chores.find(({ id }) => id === mine)!.pause).not.toBeNull();
    expect(chores.find(({ id }) => id === shared)!.pause).toBeNull();
  });

  test("a live name is still taken", async () => {
    const f = await family();
    await error(await f.send("POST", `/api/families/${f.firstKey}/members`, undefined, {
      name: "chi", color: "#F4C6D3", emoji: "🌸", language: "vi",
    }), 409, "NAME_TAKEN", "name");
  });
});

describe("POST /api/families/current/link", () => {
  test("a manager resets the link; the old key dies and devices stay in", async () => {
    const f = await family();
    const response = await f.send("POST", "/api/families/current/link", f.a.cookie);
    expect(response.status).toBe(201);
    const { familyKey } = await response.json();
    expect(familyKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(familyKey).not.toBe(f.firstKey);

    await error(await f.send("GET", `/api/families/${f.firstKey}/members`), 404, "LINK_INVALID", "familyKey");
    expect((await f.send("GET", `/api/families/${familyKey}/members`)).status).toBe(200);
    expect((await f.today(f.b)).familyKey).toBe(familyKey);
  });

  test("a join that uploads across a link reset is refused", async () => {
    const f = await family();
    const held = heldBody({ name: "Dũng", color: "#F4C6D3", emoji: "🌸", language: "vi" });
    const pending = f.send("POST", `/api/families/${f.firstKey}/members`, undefined, undefined, held.stream);
    await held.sending;
    await Bun.sleep(0);
    expect((await f.send("POST", "/api/families/current/link", f.a.cookie)).status).toBe(201);
    held.release();
    await error(await pending, 404, "LINK_INVALID", "familyKey");
    expect(f.sql("SELECT count(*) AS n FROM member")).toEqual([{ n: 3 }]);
  });

  test("a member cannot reset the link", async () => {
    const f = await family();
    await error(await f.send("POST", "/api/families/current/link", f.b.cookie), 403, "NOT_MANAGER", null);
    await error(await f.send("POST", "/api/families/current/link"), 401, "NO_ACCESS", null);
    expect((await f.today(f.b)).familyKey).toBe(f.firstKey);
  });
});
