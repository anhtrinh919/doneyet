import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { dbPath, getFamily, inFamily, insertMember, openDb } from "../src/db";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
const validMember = { name: "An", color: "#F4C6D3", emoji: "🌸", language: "vi" };

function fixture(setup = true, testMode = true) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-join-"));
  directories.push(dataDir);
  const familyKey = setup ? new URL(runSetup(dataDir, "Smiths").link).pathname.split("/").at(-1)! : "missing-family";
  const server = startServer({ dataDir, port: 0, test: testMode });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const post = (path: string, body: unknown) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const add = (fields: Record<string, unknown> = {}) => post(`/api/families/${familyKey}/members`, { ...validMember, ...fields });
  return { dataDir, server, familyKey, request, post, add };
}

async function error(response: Response, status: number, code: string, field: string | null) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: { code, field } });
}

function deviceCookie(response: Response): string {
  const header = response.headers.get("set-cookie");
  expect(header).not.toBeNull();
  const parts = header!.split(";").map((part) => part.trim());
  expect(parts[0]).toMatch(/^toggle_device=[A-Za-z0-9_-]{43}$/);
  expect(parts.slice(1).sort()).toEqual([
    "HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=34560000",
  ].sort());
  const key = parts[0]!.slice("toggle_device=".length);
  expect(Buffer.from(key, "base64url")).toHaveLength(32);
  expect(Buffer.from(key, "base64url").toString("base64url")).toBe(key);
  return parts[0]!;
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("family join API", () => {
  test("lists an empty family, then members oldest first with only public fields", async () => {
    const { dataDir, familyKey, request, add } = fixture();
    const path = `/api/families/${familyKey}/members`;
    const empty = await request(path);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ familyName: "Smiths", members: [] });
    const first = await (await add()).json();
    const second = await (await add({ name: "Bình", language: "en" })).json();
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try {
      // Reverse insertion order to prove the list follows createdAt, not row id.
      db.query("UPDATE member SET createdAt = ? WHERE id = ?").run(200, first.member.id);
      db.query("UPDATE member SET createdAt = ? WHERE id = ?").run(100, second.member.id);
    } finally { db.close(); }
    const response = await request(path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ familyName: "Smiths", members: [
      { id: second.member.id, name: "Bình", color: "#F4C6D3", emoji: "🌸" },
      { id: first.member.id, name: "An", color: "#F4C6D3", emoji: "🌸" },
    ] });
  });

  test("lists removed members too, so they can pick their old name", async () => {
    const { dataDir, familyKey, request, add } = fixture();
    const first = await (await add()).json();
    const second = await (await add({ name: "Bình" })).json();
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try {
      db.query("UPDATE member SET removedAt = 1 WHERE id = ?").run(second.member.id);
    } finally { db.close(); }
    const response = await request(`/api/families/${familyKey}/members`);
    expect(await response.json()).toEqual({ familyName: "Smiths", members: [
      { id: first.member.id, name: "An", color: "#F4C6D3", emoji: "🌸" },
      { id: second.member.id, name: "Bình", color: "#F4C6D3", emoji: "🌸" },
    ] });
  });

  test("rejects the wrong family key on every join route", async () => {
    const { request, post } = fixture();
    await error(await request("/api/families/wrong-key/members"), 404, "LINK_INVALID", "familyKey");
    await error(await post("/api/families/wrong-key/members", validMember), 404, "LINK_INVALID", "familyKey");
    await error(await post("/api/families/wrong-key/devices", { memberId: 1 }), 404, "LINK_INVALID", "familyKey");
  });

  test("starts without a family and sees setup performed while the server stays running", async () => {
    const { dataDir, request, post } = fixture(false);
    await error(await request("/api/families/missing/members"), 404, "LINK_INVALID", "familyKey");
    await error(await post("/api/families/missing/members", validMember), 404, "LINK_INVALID", "familyKey");
    await error(await post("/api/families/missing/devices", { memberId: 1 }), 404, "LINK_INVALID", "familyKey");
    const key = new URL(runSetup(dataDir, "Smiths").link).pathname.split("/").at(-1)!;
    const list = await request(`/api/families/${key}/members`);
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ familyName: "Smiths", members: [] });
    const joined = await post(`/api/families/${key}/members`, validMember);
    expect(joined.status).toBe(201);
    deviceCookie(joined);
    const { member } = await joined.json();
    expect(member).toEqual({ id: expect.any(Number), ...validMember });
    const rejoined = await post(`/api/families/${key}/devices`, { memberId: member.id });
    expect(rejoined.status).toBe(201);
    expect(await rejoined.json()).toEqual({ member });
  });

  test("normalizes whitespace and NFC before returning the exact member and secure device cookie", async () => {
    const { add, dataDir } = fixture();
    const response = await add({ name: " \tA\u0301nh   Minh\n " });
    expect(response.status).toBe(201);
    const cookie = deviceCookie(response);
    const body = await response.json();
    expect(body).toEqual({ member: { id: expect.any(Number), name: "Ánh Minh", color: "#F4C6D3", emoji: "🌸", language: "vi" } });
    expect(Number.isInteger(body.member.id)).toBe(true);
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try {
      expect(db.query("SELECT memberId FROM device WHERE deviceKey = ?").get(cookie.split("=")[1]!)).toEqual({ memberId: body.member.id });
    } finally { db.close(); }
  });

  for (const [name, fields, code, field] of [
    ["spaces", { name: " \t\n " }, "NAME_EMPTY", "name"],
    ["25 code points", { name: "ờ".repeat(25) }, "NAME_TOO_LONG", "name"],
    ["unsupported color", { color: "#ffffff" }, "COLOR_INVALID", "color"],
    ["unsupported emoji", { emoji: "🐶" }, "EMOJI_INVALID", "emoji"],
    ["unsupported language", { language: "fr" }, "LANGUAGE_INVALID", "language"],
  ] as const) {
    test(`rejects ${name} with its documented field error`, async () => {
      const { add } = fixture();
      await error(await add(fields), 422, code, field);
    });
  }

  for (const [field, invalidValues, code] of [
    ["name", [null, [], 42], "NAME_EMPTY"],
    ["color", [null, [], 42], "COLOR_INVALID"],
    ["emoji", [null, [], 42], "EMOJI_INVALID"],
    ["language", [null, [], 42], "LANGUAGE_INVALID"],
  ] as const) {
    test(`rejects non-string ${field} values with ${code}`, async () => {
      const { add } = fixture();
      for (const value of invalidValues) {
        await error(await add({ [field]: value }), 422, code, field);
      }
    });
  }

  test("accepts 24 code points, including characters represented by two UTF-16 units", async () => {
    const { add } = fixture();
    for (const name of ["ờ".repeat(24), "🐻".repeat(24)]) {
      const response = await add({ name });
      expect(response.status).toBe(201);
      expect(await response.json()).toEqual({ member: { id: expect.any(Number), ...validMember, name } });
    }
    await error(await add({ name: "🐻".repeat(25) }), 422, "NAME_TOO_LONG", "name");
  });

  for (const [first, duplicate] of [["Đan", "đan"], ["ANH", "anh"], ["Ánh", "A\u0301nh"]]) {
    test(`rejects the duplicate name ${JSON.stringify(duplicate)}`, async () => {
      const { add } = fixture();
      expect((await add({ name: first })).status).toBe(201);
      await error(await add({ name: duplicate }), 409, "NAME_TAKEN", "name");
    });
  }

  test("keeps accented and unaccented names distinct and allows shared colors and emoji", async () => {
    const { add } = fixture();
    expect((await add({ name: "Ánh" })).status).toBe(201);
    expect((await add({ name: "Anh" })).status).toBe(201);
  });

  test("joins an existing member with their stored language and a fresh device key", async () => {
    const { familyKey, add, post } = fixture();
    const added = await add();
    const firstCookie = deviceCookie(added);
    const { member } = await added.json();
    const joined = await post(`/api/families/${familyKey}/devices`, { memberId: member.id, language: "en" });
    expect(joined.status).toBe(201);
    expect(await joined.json()).toEqual({ member: { id: member.id, ...validMember } });
    expect(deviceCookie(joined)).not.toBe(firstCookie);
    await error(await post(`/api/families/${familyKey}/devices`, { memberId: 999999 }), 404, "MEMBER_NOT_FOUND", "memberId");
  });

  test("invalid JSON behaves as an empty object and receives field validation errors", async () => {
    const { familyKey, request } = fixture();
    for (const [route, status, code, field] of [
      ["members", 422, "NAME_EMPTY", "name"],
      ["devices", 404, "MEMBER_NOT_FOUND", "memberId"],
    ] as const) {
      await error(await request(`/api/families/${familyKey}/${route}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{invalid-json",
      }), status, code, field);
    }
  });
});

describe("join against a reset link", () => {
  test("a key reset before the insert refuses the join and adds no member", () => {
    const { dataDir, familyKey } = fixture();
    const db = openDb(dataDir);
    try {
      db.query("UPDATE family SET familyKey = 'new-key' WHERE id = 1").run();
      const joined = inFamily(db, familyKey, () => insertMember(db, {
        familyId: 1,
        ...validMember, language: "vi", role: "member", removedAt: null, createdAt: 1,
      }));
      expect(joined).toBeNull();
      expect(db.query("SELECT count(*) AS n FROM member").get()).toEqual({ n: 0 });
      expect(getFamily(db, 1)!.ownerMemberId).toBeNull();
      expect(inFamily(db, "new-key", () => 7)).toBe(7);
    } finally { db.close(); }
  });
});

describe("today and server boundaries", () => {
  test("requires a known device cookie", async () => {
    const { request } = fixture();
    await error(await request("/api/today"), 401, "NO_ACCESS", null);
    await error(await request("/api/today", { headers: { Cookie: "toggle_device=unknown" } }), 401, "NO_ACCESS", null);
  });

  test("returns the day and an empty chore list for a fresh family, and renews the cookie", async () => {
    const { request, add, familyKey } = fixture();
    const joined = await add();
    const cookie = deviceCookie(joined);
    const { member } = await joined.json();
    const fixedNow = Date.parse("2026-09-27T00:30:00+07:00");
    const clock = await request("/__test/now", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ now: fixedNow }),
    });
    expect(clock.status).toBe(204);
    const today = await request("/api/today", { headers: { Cookie: cookie } });
    expect(today.status).toBe(200);
    expect(deviceCookie(today)).toBe(cookie);
    expect(await today.json()).toEqual({
      now: fixedNow,
      date: "2026-09-27",
      // The first joiner of a fresh family becomes its owner and a manager.
      me: { memberId: member.id, language: "vi", alertsOn: false, role: "manager", canInviteFamily: true },
      familyName: "Smiths",
      familyKey,
      // setup takes the server zone, which the tests pin.
      timeZone: "Asia/Ho_Chi_Minh",
      ownerMemberId: member.id,
      members: [{ id: member.id, name: "An", color: "#F4C6D3", emoji: "🌸", role: "manager", removed: false, alertsOff: true }],
      chores: [],
    });
    const reset = await request("/__test/now", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ now: null }),
    });
    expect(reset.status).toBe(204);
    const before = Date.now();
    const resumed = await (await request("/api/today", { headers: { Cookie: cookie } })).json();
    expect(resumed.now).toBeGreaterThanOrEqual(before);
    expect(resumed.now).toBeLessThanOrEqual(Date.now());
  });

  test("unknown API paths have a structured 404", async () => {
    const { request } = fixture();
    await error(await request("/api/does-not-exist"), 404, "NOT_FOUND", null);
  });

  test("the clock hook is unavailable outside test mode", async () => {
    const { request } = fixture(true, false);
    const response = await request("/__test/now", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ now: 0 }),
    });
    expect(response.status).toBe(404);
  });

  test("warns at startup without a family and throttles join warnings for one minute", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { request } = fixture(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenLastCalledWith("Run bun run setup first");
      await error(await request("/api/families/missing/members"), 404, "LINK_INVALID", "familyKey");
      await error(await request("/api/families/missing/members"), 404, "LINK_INVALID", "familyKey");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("stopping the returned server also closes its database", async () => {
    const { dataDir, server } = fixture();
    expect(existsSync(`${dbPath(dataDir)}-wal`)).toBe(true);
    servers.pop();
    await server.stop(true);
    expect(existsSync(`${dbPath(dataDir)}-wal`)).toBe(false);
  });
});
