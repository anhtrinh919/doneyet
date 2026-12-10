import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertChore, openDb } from "../src/db";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
const controllers: AbortController[] = [];

function fixture() {
  setNowOverride(Date.parse("2026-09-27T07:12:00+07:00"));
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-mutes-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const db = openDb(dataDir);
  const choreId = insertChore(db, {
    familyId: 1,
    name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1,
  }, ["07:00"]);
  const otherChoreId = insertChore(db, {
    familyId: 1,
    name: "Tưới cây", emoji: "🪴", note: null, schedule: { kind: "daily" }, createdAt: 2,
  }, ["08:00"]);
  const deletedChoreId = insertChore(db, {
    familyId: 1,
    name: "Đổ rác", emoji: "🗑️", note: null, schedule: { kind: "daily" }, createdAt: 3,
  }, ["09:00"]);
  db.query("UPDATE chore SET deletedAt = ? WHERE id = ?").run(1, deletedChoreId);
  db.close();
  const server = startServer({ dataDir, port: 0, test: true, pingMs: 50 });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  async function add(name: string) {
    const response = await request(`/api/families/${familyKey}/members`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color: "#F4C6D3", emoji: "🌸", language: "vi" }),
    });
    expect(response.status).toBe(201);
    const { member } = await response.json();
    return { memberId: member.id as number, cookie: response.headers.get("set-cookie")!.split(";")[0]! };
  }
  const mute = (method: "PUT" | "DELETE", id: number | string, cookie?: string) => request(
    `/api/members/current/muted-chores/${id}`,
    { method, headers: cookie ? { Cookie: cookie } : {} },
  );
  async function today(cookie: string) {
    const response = await request("/api/today", { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    return response.json();
  }
  function muteRows() {
    const connection = new Database(join(dataDir, "toggle.sqlite"), { readonly: true });
    try { return connection.query("SELECT memberId, choreId FROM mute ORDER BY memberId, choreId").all(); }
    finally { connection.close(); }
  }
  return { server, request, add, mute, today, muteRows, choreId, otherChoreId, deletedChoreId };
}

async function expectEmpty(response: Response) {
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
}

async function expectError(response: Response, status: number, code: string, field: string | null) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, field } });
}

async function changedStream(request: ReturnType<typeof fixture>["request"], cookie: string) {
  const controller = new AbortController();
  controllers.push(controller);
  const response = await request("/api/events", { headers: { Cookie: cookie }, signal: controller.signal });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  async function nextFrame() {
    while (true) {
      const boundary = buffered.indexOf("\n\n");
      if (boundary !== -1) {
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        return frame;
      }
      const { done, value } = await reader.read();
      if (done) throw new Error("Event stream closed before a changed frame");
      buffered += decoder.decode(value, { stream: true });
    }
  }
  expect(await nextFrame()).toBe(": open");
  return async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          while (true) {
            const frame = await nextFrame();
            if (frame.startsWith(":")) continue;
            expect(frame).toBe("event: changed\ndata: {}");
            return;
          }
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("No changed frame within 1,000 ms")), 1_000);
        }),
      ]);
    } finally { clearTimeout(timer); }
  };
}

afterEach(async () => {
  while (controllers.length) controllers.pop()!.abort();
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("member chore mutes API", () => {
  test("PUT and DELETE are idempotent, affect only the caller's Today, and each success signals the caller's phones", async () => {
    const f = fixture();
    const an = await f.add("An");
    const binh = await f.add("Bình");
    const pushes: unknown[] = [];
    f.server.pusher.send = (event) => { pushes.push(event); };
    // Let join signals pass before opening the stream.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const changed = await changedStream(f.request, an.cookie);
    expect((await f.today(an.cookie)).chores.map((chore: { muted: boolean }) => chore.muted)).toEqual([false, false]);

    await expectEmpty(await f.mute("PUT", f.choreId, an.cookie));
    await changed();
    expect(pushes).toEqual([]);
    expect(f.muteRows()).toEqual([{ memberId: an.memberId, choreId: f.choreId }]);
    expect((await f.today(an.cookie)).chores.map((chore: { muted: boolean }) => chore.muted)).toEqual([true, false]);
    expect((await f.today(binh.cookie)).chores.map((chore: { muted: boolean }) => chore.muted)).toEqual([false, false]);

    await expectEmpty(await f.mute("PUT", f.choreId, an.cookie));
    await changed();
    expect(pushes).toEqual([]);
    expect(f.muteRows()).toEqual([{ memberId: an.memberId, choreId: f.choreId }]);

    await expectEmpty(await f.mute("DELETE", f.choreId, an.cookie));
    await changed();
    expect(pushes).toEqual([]);
    expect(f.muteRows()).toEqual([]);
    expect((await f.today(an.cookie)).chores.map((chore: { muted: boolean }) => chore.muted)).toEqual([false, false]);

    await expectEmpty(await f.mute("DELETE", f.choreId, an.cookie));
    await changed();
    expect(pushes).toEqual([]);
    expect(f.muteRows()).toEqual([]);
  });

  for (const method of ["PUT", "DELETE"] as const) {
    test(`${method} checks credentials and rejects noninteger, unknown, and deleted chores`, async () => {
      const f = fixture();
      const an = await f.add("An");
      await expectError(await f.mute(method, f.choreId), 401, "NO_ACCESS", null);
      for (const id of ["abc", "1.5", "-1", "999", f.deletedChoreId]) {
        await expectError(await f.mute(method, id, an.cookie), 404, "CHORE_NOT_FOUND", "choreId");
      }
      expect(f.muteRows()).toEqual([]);
    });
  }
});
