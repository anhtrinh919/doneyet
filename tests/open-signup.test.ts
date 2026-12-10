import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

const T0 = Date.parse("2026-11-01T09:00:00+07:00");
const HOUR = 3_600_000;
const person = { color: "#F4C6D3", emoji: "🌸", language: "en" };

async function fixture({ openSignup = true, setup = true, visitorHeader = "x-real-ip" as string | undefined } = {}) {
  setNowOverride(T0);
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-signup-"));
  directories.push(dataDir);
  const familyKey = setup ? new URL(runSetup(dataDir, "Smiths").link).pathname.split("/").at(-1)! : "";
  const server = startServer({ dataDir, port: 0, test: true, openSignup, visitorHeader });
  servers.push(server);
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(new URL(path, server.url), {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const sql = (query: string) => {
    const db = new Database(join(dataDir, "toggle.sqlite"));
    try {
      return db.query(query).all() as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };
  const signUp = (body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    send("POST", "/api/families", { familyName: "The Lans", name: "Lan", ...person, ...body }, headers);
  const cookieOf = (response: Response) => response.headers.get("set-cookie")!.split(";")[0]!;
  const joinFirst = async (name: string) => {
    const response = await send("POST", `/api/families/${familyKey}/members`, { name, ...person });
    expect(response.status).toBe(201);
    return cookieOf(response);
  };
  return { send, sql, signUp, cookieOf, joinFirst, familyKey, server };
}

async function error(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect((await response.json()).error.code).toBe(code);
}

test("open sign-up off — a stranger cannot start a family, and nothing is written", async () => {
  const f = await fixture({ openSignup: false });
  await error(await f.signUp(), 403, "SIGNUP_CLOSED");
  expect(f.sql("SELECT count(*) AS n FROM family")).toEqual([{ n: 1 }]);
  expect(f.sql("SELECT count(*) AS n FROM member")).toEqual([{ n: 0 }]);
});

test("config tells the app whether sign-up is open", async () => {
  const open = await fixture();
  expect(await (await open.send("GET", "/api/config")).json()).toEqual({ openSignup: true });
  const closed = await fixture({ openSignup: false });
  expect(await (await closed.send("GET", "/api/config")).json()).toEqual({ openSignup: false });
});

test("open sign-up on — a stranger starts a family as its owner and manager, with the sample chore, seeing only that", async () => {
  const f = await fixture();
  const owner = await f.joinFirst("Anh");
  const response = await f.signUp();
  expect(response.status).toBe(201);
  const body = await response.json();
  expect(body.member.name).toBe("Lan");
  expect(typeof body.familyKey).toBe("string");

  const today = await (await f.send("GET", "/api/today", undefined, { Cookie: f.cookieOf(response) })).json();
  expect(today.familyName).toBe("The Lans");
  expect(today.familyKey).toBe(body.familyKey);
  expect(today.me.role).toBe("manager");
  expect(today.ownerMemberId).toBe(today.me.memberId);
  expect(today.members.map((m: { name: string }) => m.name)).toEqual(["Lan"]);
  expect(today.chores.map((c: { name: string; emoji: string }) => [c.name, c.emoji])).toEqual([["Water the plants", "🪴"]]);
  expect(today.chores[0].slots.map((s: { time: string }) => s.time)).toEqual(["07:00"]);

  // The first family's list does not show the newcomer, and the push key is the server's one key.
  const first = await (await f.send("GET", `/api/families/${f.familyKey}/members`)).json();
  expect(first.members.map((m: { name: string }) => m.name)).toEqual(["Anh"]);
  expect(f.sql("SELECT name FROM family ORDER BY id")).toEqual([{ name: "Smiths" }, { name: "The Lans" }]);
  expect(f.sql("SELECT count(DISTINCT vapidPublicKey) AS n FROM family")).toEqual([{ n: 1 }]);
  expect(owner).not.toBe(f.cookieOf(response));
});

test("a family started from open sign-up never sees invite requests or makes new-family links", async () => {
  const f = await fixture();
  const first = await f.joinFirst("Anh");
  await f.send("POST", "/api/invite-requests", { name: "Zed", email: "zed@example.com" });
  const cookie = f.cookieOf(await f.signUp());

  await error(await f.send("GET", "/api/invite-requests", undefined, { Cookie: cookie }), 403, "NOT_OWNER");
  await error(await f.send("POST", "/api/invites", {}, { Cookie: cookie }), 403, "NOT_OWNER");
  // The first family's owner still sees it.
  const seen = await (await f.send("GET", "/api/invite-requests", undefined, { Cookie: first })).json();
  expect(seen.requests.map((r: { email: string }) => r.email)).toEqual(["zed@example.com"]);
});

test("bad family or member fields are refused and write nothing", async () => {
  const f = await fixture();
  await error(await f.signUp({ familyName: "   " }), 422, "FAMILY_NAME_EMPTY");
  await error(await f.signUp({ familyName: "x".repeat(41) }), 422, "FAMILY_NAME_TOO_LONG");
  await error(await f.signUp({ name: "" }), 422, "NAME_EMPTY");
  await error(await f.signUp({ color: "red" }), 422, "COLOR_INVALID");
  expect(f.sql("SELECT count(*) AS n FROM family")).toEqual([{ n: 1 }]);
  expect(f.sql("SELECT count(*) AS n FROM chore")).toEqual([{ n: 0 }]);
});

test("a server never set up cannot start a family", async () => {
  const f = await fixture({ setup: false });
  await error(await f.signUp(), 503, "NOT_SET_UP");
});

test("per visitor: 5 new families an hour, then TOO_MANY, then free again after the hour", async () => {
  const f = await fixture();
  const visitor = { "X-Real-IP": "203.0.113.7" };
  for (let i = 0; i < 5; i++) expect((await f.signUp({ familyName: `Fam ${i}` }, visitor)).status).toBe(201);
  await error(await f.signUp({ familyName: "Fam 5" }, visitor), 429, "TOO_MANY");
  expect(f.sql("SELECT count(*) AS n FROM family")).toEqual([{ n: 6 }]);

  // Another visitor is unaffected.
  expect((await f.signUp({}, { "X-Real-IP": "203.0.113.8" })).status).toBe(201);

  setNowOverride(T0 + HOUR + 1);
  expect((await f.signUp({ familyName: "Fam 6" }, visitor)).status).toBe(201);
});

test("refused tries do not use up a visitor's five", async () => {
  const f = await fixture();
  const visitor = { "X-Real-IP": "203.0.113.9" };
  for (let i = 0; i < 6; i++) await error(await f.signUp({ familyName: "" }, visitor), 422, "FAMILY_NAME_EMPTY");
  for (let i = 0; i < 5; i++) expect((await f.signUp({}, visitor)).status).toBe(201);
});

/** Starts `count` families, each from its own visitor address, and checks each is made. */
async function fill(f: Awaited<ReturnType<typeof fixture>>, count: number, from = 0) {
  for (let i = from; i < from + count; i++) {
    const made = await f.signUp({ familyName: `Fam ${i}` }, { "X-Real-IP": `198.51.${i >> 8}.${i & 255}` });
    expect(made.status, `family ${i}`).toBe(201);
  }
}
const stranger = (n: number) => ({ "X-Real-IP": `192.0.2.${n}` });

test("site-wide: 60 new families an hour across all visitors, then BUSY, then free again after the hour", async () => {
  const f = await fixture();
  const owner = await f.joinFirst("Anh");
  // One visitor's refused tries (TOO_MANY) do not count toward the 60.
  const noisy = { "X-Real-IP": "203.0.113.50" };
  for (let i = 0; i < 5; i++) expect((await f.signUp({}, noisy)).status).toBe(201);
  for (let i = 0; i < 10; i++) await error(await f.signUp({}, noisy), 429, "TOO_MANY");
  await fill(f, 55);
  expect(f.sql("SELECT count(*) AS n FROM family")).toEqual([{ n: 61 }]);

  await error(await f.signUp({ familyName: "One too many" }, stranger(1)), 429, "BUSY");
  expect(f.sql("SELECT count(*) AS n FROM family")).toEqual([{ n: 61 }]);

  // New-family links are not counted or limited.
  const { code } = await (await f.send("POST", "/api/invites", {}, { Cookie: owner })).json();
  const byLink = await f.send("POST", `/api/invites/${code}`, { familyName: "By link", name: "Lan", ...person });
  expect(byLink.status).toBe(201);

  setNowOverride(T0 + HOUR + 1);
  expect((await f.signUp({ familyName: "Next hour" }, stranger(2))).status).toBe(201);
});

test("site-wide: refused tries do not use up the ceiling, and links do not either", async () => {
  const f = await fixture();
  const owner = await f.joinFirst("Anh");
  await fill(f, 59);
  setNowOverride(T0 + 30 * 60_000);
  await fill(f, 1, 59);
  // Refused at the ceiling, near the end of the first hour: not counted.
  setNowOverride(T0 + HOUR - 1);
  for (let i = 0; i < 3; i++) await error(await f.signUp({}, stranger(i)), 429, "BUSY");
  const { code } = await (await f.send("POST", "/api/invites", {}, { Cookie: owner })).json();
  expect((await f.send("POST", `/api/invites/${code}`, { familyName: "By link", name: "Lan", ...person })).status).toBe(201);
  // The first 59 are an hour old; the 60th (half an hour in) is the only one left, so 59 more fit and the next is refused.
  setNowOverride(T0 + HOUR + 1);
  await fill(f, 59, 100);
  await error(await f.signUp({}, stranger(9)), 429, "BUSY");
});

test("site-wide: the first BUSY refusal in an hour alerts the owner, and later ones do not", async () => {
  const f = await fixture();
  const alerts: number[] = [];
  f.server.pusher.sendSignupsPaused = (count) => void alerts.push(count);
  await error(await f.signUp({ familyName: "" }, stranger(1)), 422, "FAMILY_NAME_EMPTY");
  await fill(f, 60);
  expect(alerts).toEqual([]);

  await error(await f.signUp({}, stranger(1)), 429, "BUSY");
  expect(alerts).toEqual([60]);
  setNowOverride(T0 + 30 * 60_000);
  await error(await f.signUp({}, stranger(2)), 429, "BUSY");
  await error(await f.signUp({}, stranger(3)), 429, "BUSY");
  expect(alerts).toEqual([60]);

  // An hour later the 60 are old: 60 more, then the next refusal alerts again.
  setNowOverride(T0 + HOUR + 1);
  await fill(f, 60, 100);
  await error(await f.signUp({}, stranger(4)), 429, "BUSY");
  await error(await f.signUp({}, stranger(5)), 429, "BUSY");
  expect(alerts).toEqual([60, 60]);
});

test("site-wide: a refusal by the per-visitor limit sends no alert", async () => {
  const f = await fixture();
  const alerts: number[] = [];
  f.server.pusher.sendSignupsPaused = (count) => void alerts.push(count);
  for (let i = 0; i < 5; i++) expect((await f.signUp({}, stranger(1))).status).toBe(201);
  await error(await f.signUp({}, stranger(1)), 429, "TOO_MANY");
  expect(alerts).toEqual([]);
});

test("with a visitor header set, that header names the visitor, and other headers are ignored", async () => {
  const f = await fixture({ visitorHeader: "cf-connecting-ip" });
  // Same CF-Connecting-IP with different X-Real-IP and forwarded chains: one visitor.
  for (let i = 0; i < 5; i++) {
    expect((await f.signUp({}, { "CF-Connecting-IP": "198.51.100.1", "X-Real-IP": `10.0.0.${i}`, "X-Forwarded-For": `10.1.0.${i}` })).status).toBe(201);
  }
  await error(await f.signUp({}, { "CF-Connecting-IP": "198.51.100.1", "X-Real-IP": "10.9.9.9" }), 429, "TOO_MANY");
  expect((await f.signUp({}, { "CF-Connecting-IP": "198.51.100.2" })).status).toBe(201);
});

test("with no visitor header set, only the connection names the visitor, so a sent header changes nothing", async () => {
  const f = await fixture({ visitorHeader: "" }); // "" means unset (undefined would take the default)
  for (let i = 0; i < 5; i++) {
    expect((await f.signUp({}, { "X-Real-IP": `203.0.113.${i}`, "X-Forwarded-For": `203.0.114.${i}`, "CF-Connecting-IP": `203.0.115.${i}` })).status).toBe(201);
  }
  await error(await f.signUp({}, { "X-Real-IP": "203.0.113.99" }), 429, "TOO_MANY");
});

test("a phone already in a family leaves it, as with a new-family link", async () => {
  const f = await fixture();
  await f.joinFirst("Anh");
  const mama = await f.joinFirst("Mama");
  const response = await f.signUp({}, { Cookie: mama });
  expect(response.status).toBe(201);
  // Mama's old device is gone, and as the last phone she left the first family.
  await error(await f.send("GET", "/api/today", undefined, { Cookie: mama }), 401, "NO_ACCESS");
  expect(f.sql("SELECT name, removedAt IS NOT NULL AS gone FROM member WHERE familyId = 1 ORDER BY id"))
    .toEqual([{ name: "Anh", gone: 0 }, { name: "Mama", gone: 1 }]);
});

test("/start serves the app page to a visitor", async () => {
  const f = await fixture();
  const page = await f.send("GET", "/start");
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain('<div id="app">');
  expect((await f.send("HEAD", "/start")).status).toBe(200);
  expect((await f.send("POST", "/start", {})).status).toBe(405);
});

test("a family started with the phone's zone keeps it, and its today follows that zone", async () => {
  const f = await fixture();
  const response = await f.signUp({ timeZone: "America/New_York" });
  expect(response.status).toBe(201);
  expect(f.sql("SELECT name, timeZone FROM family ORDER BY id")).toEqual([
    { name: "Smiths", timeZone: "Asia/Ho_Chi_Minh" },
    { name: "The Lans", timeZone: "America/New_York" },
  ]);
  // T0 is 09:00 on 1 November in Asia, still 22:00 on 31 October in New York.
  const today = await (await f.send("GET", "/api/today", undefined, { Cookie: f.cookieOf(response) })).json();
  expect(today.timeZone).toBe("America/New_York");
  expect(today.date).toBe("2026-10-31");
  const history = await (await f.send("GET", "/api/history", undefined, { Cookie: f.cookieOf(response) })).json();
  expect([history.today, history.startDate]).toEqual(["2026-10-31", "2026-10-31"]);
});

test("a missing or unknown zone falls back to the server's own zone", async () => {
  const before = process.env.TZ;
  try {
    process.env.TZ = "Europe/Berlin";
    const f = await fixture();
    expect((await f.signUp({ familyName: "Unknown", timeZone: "Mars/Olympus" })).status).toBe(201);
    expect((await f.signUp({ familyName: "Missing" }, { "x-real-ip": "203.0.113.9" })).status).toBe(201);
    expect((await f.signUp({ familyName: "Number", timeZone: 7 }, { "x-real-ip": "203.0.113.10" })).status).toBe(201);
    expect(f.sql("SELECT name, timeZone FROM family WHERE id > 1 ORDER BY id")).toEqual([
      { name: "Unknown", timeZone: "Europe/Berlin" },
      { name: "Missing", timeZone: "Europe/Berlin" },
      { name: "Number", timeZone: "Europe/Berlin" },
    ]);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test("each new family alerts the owner with its name; a refused sign-up does not", async () => {
  const f = await fixture();
  const alerts: string[] = [];
  f.server.pusher.sendNewFamily = (name) => void alerts.push(name);
  await error(await f.signUp({ familyName: "" }, stranger(1)), 422, "FAMILY_NAME_EMPTY");
  expect(alerts).toEqual([]);
  expect((await f.signUp({ familyName: "The Parkers" }, stranger(1))).status).toBe(201);
  expect(alerts).toEqual(["The Parkers"]);
});
