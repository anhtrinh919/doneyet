import { afterEach, describe, expect, mock, test } from "bun:test";
import type { Server } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertChore, openDb } from "../src/db";
import { createEventHub } from "../src/events";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { COLORS, EMOJI } from "../src/shared/constants";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
const controllers: AbortController[] = [];
const hubs: ReturnType<typeof createEventHub>[] = [];

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-events-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const db = openDb(dataDir);
  // A fresh family has no chores: add one so slot 1 exists.
  insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
  db.close();
  const server = startServer({ dataDir, port: 0, test: true, pingMs: 50 });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const add = (name: string) => request(`/api/families/${familyKey}/members`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color: COLORS[0], emoji: EMOJI[0], language: "vi" }),
  });
  return { request, add, familyKey };
}

async function joinedCookie(add: ReturnType<typeof fixture>["add"]): Promise<string> {
  const response = await add("An");
  expect(response.status).toBe(201);
  const cookie = response.headers.get("set-cookie");
  expect(cookie).not.toBeNull();
  await response.json();
  // The join's own "changed" signal goes out on the next timer tick.
  // Let it pass, so a stream opened next starts clean.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return cookie!.split(";")[0]!;
}

async function within<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Stream did not respond within ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function frameReader(response: Response) {
  expect(response.body).not.toBeNull();
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";

  async function nextFrame(): Promise<string> {
    while (true) {
      const boundary = buffered.indexOf("\n\n");
      if (boundary !== -1) {
        const frame = buffered.slice(0, boundary);
        buffered = buffered.slice(boundary + 2);
        return frame;
      }
      const { done, value } = await reader.read();
      if (done) throw new Error("Event stream closed before the expected frame");
      buffered += decoder.decode(value, { stream: true });
    }
  }

  return {
    next: (timeoutMs = 200) => within(nextFrame(), timeoutMs),
    changed: () => within((async () => {
      while (true) {
        const frame = await nextFrame();
        if (frame.startsWith(":")) continue;
        expect(frame).toBe("event: changed\ndata: {}");
        return;
      }
    })(), 1_000),
  };
}

async function openStream(request: ReturnType<typeof fixture>["request"], cookie: string) {
  const controller = new AbortController();
  controllers.push(controller);
  const response = await within(request("/api/events", {
    headers: { Cookie: cookie },
    signal: controller.signal,
  }), 1_000);
  expect(response.status).toBe(200);
  return { response, controller, frames: frameReader(response) };
}

async function waitUntil(condition: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error("Event hub did not release the aborted client");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

afterEach(async () => {
  while (controllers.length) controllers.pop()!.abort();
  while (hubs.length) hubs.pop()!.close();
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("live event stream", () => {
  test("a joined device gets exact SSE headers, an immediate open comment, and a ping within 200 ms", async () => {
    const { request, add } = fixture();
    const cookie = await joinedCookie(add);
    const { response, frames } = await openStream(request, cookie);

    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(await frames.next()).toBe(": open");
    expect(await frames.next(200)).toBe(": ping");
  });

  test("an open stream receives changed after a mark, its undo, and either kind of join", async () => {
    // Keep the mark and undo on the same Vietnam day even across a real midnight.
    setNowOverride(Date.parse("2026-09-27T07:12:00+07:00"));
    const { request, add, familyKey } = fixture();
    const cookie = await joinedCookie(add);
    const { frames } = await openStream(request, cookie);
    expect(await frames.next()).toBe(": open");

    const mark = await request("/api/marks/2026-09-27/1", {
      method: "PUT", headers: { Cookie: cookie },
    });
    expect(mark.status).toBe(201);
    await mark.json();
    await frames.changed();

    const undo = await request("/api/marks/2026-09-27/1", {
      method: "DELETE", headers: { Cookie: cookie },
    });
    expect(undo.status).toBe(204);
    await frames.changed();

    const joined = await add("Bình");
    expect(joined.status).toBe(201);
    const { member } = await joined.json();
    await frames.changed();

    const secondDevice = await request(`/api/families/${familyKey}/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memberId: member.id }),
    });
    expect(secondDevice.status).toBe(201);
    await secondDevice.json();
    await frames.changed();
  });

  test("missing and unknown device cookies receive a 401 JSON error", async () => {
    const { request } = fixture();
    for (const cookie of [undefined, "toggle_device=unknown-device"]) {
      const response = await request("/api/events", cookie ? { headers: { Cookie: cookie } } : undefined);
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(await response.json()).toEqual({ error: { code: "NO_ACCESS", field: null } });
    }
  });

  test("aborting a client removes it from the event hub", async () => {
    const hub = createEventHub({ pingMs: 50 });
    hubs.push(hub);
    const controller = new AbortController();
    controllers.push(controller);
    const request = new Request("http://localhost/api/events", { signal: controller.signal });
    const timeout = mock(() => {});
    const server = { timeout } as unknown as Server;

    expect(hub.size()).toBe(0);
    const response = hub.response(request, server, 1, 1, "device-1");
    expect(timeout).toHaveBeenCalledWith(request, 0);
    expect(hub.size()).toBe(1);
    expect(await frameReader(response).next()).toBe(": open");

    controller.abort();
    await waitUntil(() => hub.size() === 0);
    expect(hub.size()).toBe(0);
  });

  test("a closed hub rejects new streams without registering them", async () => {
    const hub = createEventHub({ pingMs: 60_000 });
    hubs.push(hub);
    const request = new Request("http://localhost/api/events");
    const timeout = mock(() => {});
    const server = { timeout } as unknown as Server;

    hub.close();
    const response = hub.response(request, server, 1, 1, "device-1");

    expect(response.status).toBe(503);
    expect(hub.size()).toBe(0);
    expect(timeout).not.toHaveBeenCalled();
  });

  test("drops a client whose unread event queue grows beyond 64 KB", () => {
    const hub = createEventHub({ pingMs: 60_000 });
    hubs.push(hub);
    const request = new Request("http://localhost/api/events");
    const server = { timeout: mock(() => {}) } as unknown as Server;

    hub.response(request, server, 1, 1, "device-1");
    expect(hub.size()).toBe(1);
    for (let index = 0; index < 3_000 && hub.size() > 0; index += 1) hub.emit(1);

    expect(hub.size()).toBe(0);
  });

  test("closeMember ends every stream of that member and leaves the others open", async () => {
    const hub = createEventHub({ pingMs: 60_000 });
    hubs.push(hub);
    const server = { timeout: mock(() => {}) } as unknown as Server;

    const response7a = hub.response(new Request("http://localhost/api/events"), server, 7, 1, "device-7");
    const response7b = hub.response(new Request("http://localhost/api/events"), server, 7, 1, "device-7b");
    const response8 = hub.response(new Request("http://localhost/api/events"), server, 8, 1, "device-8");
    expect(hub.size()).toBe(3);

    const reader7a = response7a.body!.getReader();
    const reader7b = response7b.body!.getReader();
    const frames8 = frameReader(response8);
    await reader7a.read();
    await reader7b.read();
    await frames8.next();

    hub.closeMember(7);

    const [done7a, done7b] = await Promise.all([
      within(reader7a.read(), 500),
      within(reader7b.read(), 500),
    ]);
    expect(done7a.done).toBe(true);
    expect(done7b.done).toBe(true);
    expect(hub.size()).toBe(1);

    hub.emit(1);
    await frames8.changed();
  });

  test("deleting a member closes their open /api/events stream", async () => {
    const { request, add } = fixture();
    const managerCookie = await joinedCookie(add);
    const memberResponse = await add("Bình");
    expect(memberResponse.status).toBe(201);
    const { member } = await memberResponse.json();
    const memberCookie = memberResponse.headers.get("set-cookie")!.split(";")[0]!;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const controller = new AbortController();
    controllers.push(controller);
    const response = await within(request("/api/events", {
      headers: { Cookie: memberCookie },
      signal: controller.signal,
    }), 1_000);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();

    const removed = await request(`/api/members/${member.id}`, {
      method: "DELETE",
      headers: { Cookie: managerCookie },
    });
    expect(removed.status).toBe(204);

    const result = await within((async () => {
      while (true) {
        const { done } = await reader.read();
        if (done) return true;
      }
    })(), 500);
    expect(result).toBe(true);
  });

  test("a phone that joins again closes its old device's stream, so it reconnects as the new member", async () => {
    const { request, add, familyKey } = fixture();
    const oldCookie = await joinedCookie(add);

    const controller = new AbortController();
    controllers.push(controller);
    const response = await within(request("/api/events", {
      headers: { Cookie: oldCookie },
      signal: controller.signal,
    }), 1_000);
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();

    // Same path as switching families: the join swaps this phone's device.
    const rejoined = await request(`/api/families/${familyKey}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: oldCookie },
      body: JSON.stringify({ name: "Chi", color: COLORS[1], emoji: EMOJI[1], language: "vi" }),
    });
    expect(rejoined.status).toBe(201);

    const result = await within((async () => {
      while (true) {
        const { done } = await reader.read();
        if (done) return true;
      }
    })(), 500);
    expect(result).toBe(true);
  });
});
