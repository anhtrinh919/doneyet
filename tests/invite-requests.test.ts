import { afterEach, expect, test } from "bun:test";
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

async function fixture() {
  setNowOverride(Date.parse("2026-10-23T09:00:00+07:00"));
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-asks-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true });
  servers.push(server);
  const send = (method: string, path: string, body?: unknown, cookie?: string) => fetch(new URL(path, server.url), {
    method,
    redirect: "manual",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const form = (fields: Record<string, string>) => fetch(new URL("/api/invite-requests", server.url), {
    method: "POST",
    redirect: "manual",
    body: new URLSearchParams(fields),
  });
  const join_ = async (name: string) => {
    const response = await send("POST", `/api/families/${familyKey}/members`, { name, color: "#F4C6D3", emoji: "🌸", language: "en" });
    expect(response.status).toBe(201);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  };
  const owner = await join_("Anh");
  const list = async (cookie = owner) => (await (await send("GET", "/api/invite-requests", undefined, cookie)).json()).requests as
    { id: number; name: string; email: string; createdAt: number }[];
  const secondFamilyOwner = async () => {
    const { code } = await (await send("POST", "/api/invites", {}, owner)).json() as { code: string };
    const response = await send("POST", `/api/invites/${code}`, { familyName: "Nhà Lan", name: "Lan", color: "#F4C6D3", emoji: "🌸", language: "en" });
    expect(response.status).toBe(201);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  };
  return { send, form, join_, owner, list, secondFamilyOwner };
}

test("invite requests — a stranger asks with a name and email, and the owner sees it", async () => {
  const f = await fixture();
  const asked = await f.send("POST", "/api/invite-requests", { name: "  Lan Phạm ", email: " Lan@Example.COM " });
  expect(asked.status).toBe(202);
  expect(await f.list()).toEqual([
    { id: 1, name: "Lan Phạm", email: "lan@example.com", createdAt: Date.parse("2026-10-23T09:00:00+07:00") },
  ]);
});

test("invite requests — a repeat email keeps one row and gets the same reply", async () => {
  const f = await fixture();
  expect((await f.send("POST", "/api/invite-requests", { name: "Lan", email: "lan@example.com" })).status).toBe(202);
  expect((await f.send("POST", "/api/invite-requests", { name: "Lan P", email: "LAN@example.com" })).status).toBe(202);
  expect(await f.list()).toHaveLength(1);
});

test("invite requests — a bad email, an empty or long name, or a big body is refused", async () => {
  const f = await fixture();
  for (const [body, field] of [
    [{ name: "Lan", email: "lan" }, "email"],
    [{ name: "Lan", email: "lan@example" }, "email"],
    [{ name: "Lan", email: `${"a".repeat(250)}@example.com` }, "email"],
    [{ name: "   ", email: "lan@example.com" }, "name"],
    [{ name: "x".repeat(61), email: "lan@example.com" }, "name"],
    [{ email: "lan@example.com" }, "name"],
  ] as const) {
    const response = await f.send("POST", "/api/invite-requests", body);
    expect(response.status).toBe(422);
    expect((await response.json()).error.field).toBe(field);
  }
  const big = await f.send("POST", "/api/invite-requests", { name: "Lan", email: "lan@example.com", pad: "x".repeat(5000) });
  expect(big.status).toBe(413);
  expect(await f.list()).toEqual([]);
});

test("invite requests — a filled hidden field looks accepted but stores nothing", async () => {
  const f = await fixture();
  expect((await f.send("POST", "/api/invite-requests", { name: "Bot", email: "bot@example.com", website: "x" })).status).toBe(202);
  expect(await f.list()).toEqual([]);
});

test("invite requests — after 10 new requests in an hour, more wait until the hour passes", async () => {
  const f = await fixture();
  for (let i = 0; i < 10; i += 1) {
    expect((await f.send("POST", "/api/invite-requests", { name: "P", email: `p${i}@example.com` })).status).toBe(202);
  }
  expect((await f.send("POST", "/api/invite-requests", { name: "P", email: "late@example.com" })).status).toBe(429);
  expect((await f.form({ name: "P", email: "late@example.com" })).headers.get("location")).toBe("/#ask-busy");
  setNowOverride(Date.parse("2026-10-23T10:00:01+07:00"));
  expect((await f.send("POST", "/api/invite-requests", { name: "P", email: "late@example.com" })).status).toBe(202);
  expect(await f.list()).toHaveLength(11);
});

test("invite requests — a plain form post goes back to the landing page's thanks or error", async () => {
  const f = await fixture();
  const ok = await f.form({ name: "Lan", email: "lan@example.com", website: "" });
  expect(ok.status).toBe(303);
  expect(ok.headers.get("location")).toBe("/#asked");
  const bad = await f.form({ name: "Lan", email: "nope" });
  expect(bad.status).toBe(303);
  expect(bad.headers.get("location")).toBe("/#ask-error");
  expect(await f.list()).toHaveLength(1);
});

test("invite requests — only the first family's owner can list or remove them", async () => {
  const f = await fixture();
  await f.send("POST", "/api/invite-requests", { name: "Lan", email: "lan@example.com" });
  const other = await f.join_("Bình");
  expect((await f.send("GET", "/api/invite-requests", undefined, other)).status).toBe(403);
  expect((await f.send("GET", "/api/invite-requests")).status).toBe(401);
  expect((await f.send("DELETE", "/api/invite-requests/1", undefined, other)).status).toBe(403);
  expect(await f.list()).toHaveLength(1);

  expect((await f.send("DELETE", "/api/invite-requests/1", undefined, f.owner)).status).toBe(204);
  expect(await f.list()).toEqual([]);
  expect((await f.send("DELETE", "/api/invite-requests/1", undefined, f.owner)).status).toBe(404);
});

test("invite requests — a second family's owner can't list or remove them", async () => {
  const f = await fixture();
  await f.send("POST", "/api/invite-requests", { name: "Lan", email: "lan@example.com" });
  const lan = await f.secondFamilyOwner();
  expect((await f.send("GET", "/api/invite-requests", undefined, lan)).status).toBe(403);
  expect((await f.send("DELETE", "/api/invite-requests/1", undefined, lan)).status).toBe(403);
  expect(await f.list()).toHaveLength(1);
});

test("invite requests — the newest request is listed first", async () => {
  const f = await fixture();
  await f.send("POST", "/api/invite-requests", { name: "First", email: "a@example.com" });
  setNowOverride(Date.parse("2026-10-23T09:05:00+07:00"));
  await f.send("POST", "/api/invite-requests", { name: "Second", email: "b@example.com" });
  expect((await f.list()).map((request) => request.name)).toEqual(["Second", "First"]);
});
