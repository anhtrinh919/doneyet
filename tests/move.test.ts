import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const OLD = "https://old.example.com";
const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];

afterEach(() => {
  setNowOverride(null);
  for (const server of servers.splice(0)) server.stop(true);
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture(moveFrom: string | null = OLD) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-move-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true, moveFrom: moveFrom ?? undefined });
  servers.push(server);
  /** A request as if it came in on `host`, without following redirects. */
  const on = (host: string, path: string, cookie?: string, init: RequestInit = {}) => fetch(new URL(path, server.url), {
    redirect: "manual",
    ...init,
    headers: { Host: host, ...(cookie ? { Cookie: cookie } : {}), ...init.headers },
  });
  async function joinedKey(name = "An"): Promise<string> {
    const response = await on("old.example.com", `/api/families/${familyKey}/members`, undefined, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color: "#F4C6D3", emoji: "🌸", language: "vi" }),
    });
    expect(response.status).toBe(201);
    return response.headers.get("set-cookie")!.match(/toggle_device=([^;]+)/)![1]!;
  }
  return { on, joinedKey };
}

function cookies(response: Response): string[] {
  return response.headers.getSetCookie();
}

test("move — given a phone with no key opens the new address, it is sent once to the old address", async () => {
  const { on } = fixture();
  const response = await on("doneyet.me", "/app");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(`${OLD}/move`);
});

test("move — given the phone holds an old key, the old address sends it back with a code, and the new address saves the same key", async () => {
  const { on, joinedKey } = fixture();
  const key = await joinedKey();

  const handoff = await on("old.example.com", "/move", `toggle_device=${key}`);
  expect(handoff.status).toBe(302);
  const location = handoff.headers.get("location")!;
  expect(location).toMatch(/^https:\/\/doneyet\.me\/move\/[A-Za-z0-9_-]{20,}$/);

  const landed = await on("doneyet.me", new URL(location).pathname);
  expect(landed.status).toBe(302);
  expect(landed.headers.get("location")).toBe("/app?moved=1");
  expect(cookies(landed).some((cookie) => cookie.startsWith(`toggle_device=${key};`))).toBe(true);

  const today = await on("doneyet.me", "/api/today", `toggle_device=${key}`);
  expect(today.status).toBe(200);
});

test("move — a code works only once", async () => {
  const { on, joinedKey } = fixture();
  const key = await joinedKey();
  const path = new URL((await on("old.example.com", "/move", `toggle_device=${key}`)).headers.get("location")!).pathname;
  await on("doneyet.me", path);

  const again = await on("doneyet.me", path);
  expect(again.headers.get("location")).toBe("/app?moved=1");
  expect(cookies(again).some((cookie) => cookie.startsWith("toggle_device="))).toBe(false);
  // A failed code blocks retries for 10 minutes only, so a later visit tries again.
  expect(cookies(again).find((cookie) => cookie.startsWith("toggle_moved=1;"))).toContain("Max-Age=600");
});

test("move — a code older than 2 minutes fails", async () => {
  const { on, joinedKey } = fixture();
  const key = await joinedKey();
  const start = Date.now();
  setNowOverride(start);
  const path = new URL((await on("old.example.com", "/move", `toggle_device=${key}`)).headers.get("location")!).pathname;
  setNowOverride(start + 120_001);

  const late = await on("doneyet.me", path);
  expect(cookies(late).some((cookie) => cookie.startsWith("toggle_device="))).toBe(false);
});

test("move — given the phone has no old key, it comes back marked as tried, and is never sent again", async () => {
  const { on } = fixture();
  const handoff = await on("old.example.com", "/move");
  expect(handoff.headers.get("location")).toBe("https://doneyet.me/move/none");

  const back = await on("doneyet.me", "/move/none");
  expect(back.headers.get("location")).toBe("/app?moved=1");
  const tried = cookies(back).find((cookie) => cookie.startsWith("toggle_moved=1;"));
  expect(tried).toBeDefined();
  expect(tried).toContain("Max-Age=31536000");

  const home = await on("doneyet.me", "/app", "toggle_moved=1");
  expect(home.status).toBe(200);
});

test("move — a phone already signed in on the new address is never sent away", async () => {
  const { on, joinedKey } = fixture();
  const key = await joinedKey();
  expect((await on("doneyet.me", "/app", `toggle_device=${key}`)).status).toBe(200);
});

test("move — a phone signed in only on the old address, opening the landing page, comes back signed in to the app", async () => {
  const { on, joinedKey } = fixture();
  const key = await joinedKey();
  const bounce = await on("doneyet.me", "/");
  expect(bounce.headers.get("location")).toBe(`${OLD}/move?from=landing`);

  const handoff = await on("old.example.com", "/move?from=landing", `toggle_device=${key}`);
  const landed = await on("doneyet.me", new URL(handoff.headers.get("location")!).pathname);
  expect(landed.headers.get("location")).toBe("/app?moved=1");
  expect(cookies(landed).some((cookie) => cookie.startsWith(`toggle_device=${key};`))).toBe(true);
});

test("move — a visitor with no old key goes back to the landing page, and is never sent again", async () => {
  const { on } = fixture();
  const handoff = await on("old.example.com", "/move?from=landing");
  expect(handoff.headers.get("location")).toBe("https://doneyet.me/move/none?from=landing");
  const back = await on("doneyet.me", "/move/none?from=landing");
  expect(back.headers.get("location")).toBe("/?moved=1");
  expect((await on("doneyet.me", "/?moved=1")).status).toBe(200);
  expect((await on("doneyet.me", "/", "toggle_moved=1")).status).toBe(200);
});

test("move — the old address never sends phones away", async () => {
  const { on } = fixture();
  expect((await on("old.example.com", "/app")).status).toBe(200);
});

test("move — join links never bounce", async () => {
  const { on } = fixture();
  expect((await on("doneyet.me", "/join/anything")).status).toBe(200);
});

test("move — without TOGGLE_MOVE_FROM, nothing bounces", async () => {
  const { on } = fixture(null);
  expect((await on("doneyet.me", "/app")).status).toBe(200);
  expect((await on("old.example.com", "/move")).status).not.toBe(302);
});

test("move — the return trip marks the address, so a browser that drops cookies does not loop", async () => {
  const { on } = fixture();
  expect((await on("doneyet.me", "/app?moved=1")).status).toBe(200);
});

test("move — a trailing slash in TOGGLE_MOVE_FROM still bounces to /move", async () => {
  const { on } = fixture(`${OLD}/`);
  expect((await on("doneyet.me", "/app")).headers.get("location")).toBe(`${OLD}/move`);
});

test("move — an invalid TOGGLE_MOVE_FROM refuses to start", () => {
  expect(() => fixture("not a url")).toThrow();
});

test("move — a HEAD request never uses up a code", async () => {
  const { on, joinedKey } = fixture();
  const key = await joinedKey();
  const path = new URL((await on("old.example.com", "/move", `toggle_device=${key}`)).headers.get("location")!).pathname;
  expect((await on("doneyet.me", path, undefined, { method: "HEAD" })).status).toBe(405);
  const landed = await on("doneyet.me", path);
  expect(cookies(landed).some((cookie) => cookie.startsWith(`toggle_device=${key};`))).toBe(true);
});

test("move — a phone already signed in on the new address keeps its own key", async () => {
  const { on, joinedKey } = fixture();
  const mine = await joinedKey();
  const theirs = await joinedKey("Bình");
  const path = new URL((await on("old.example.com", "/move", `toggle_device=${theirs}`)).headers.get("location")!).pathname;
  const landed = await on("doneyet.me", path, `toggle_device=${mine}`);
  expect(cookies(landed).some((cookie) => cookie.startsWith("toggle_device="))).toBe(false);
});
