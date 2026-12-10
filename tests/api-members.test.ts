import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
const validMember = { name: "An", color: "#F4C6D3", emoji: "🌸", language: "vi" };

function fixture(onChange: () => void | Promise<void> = () => {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-api-members-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const server = startServer({ dataDir, port: 0, test: true, onChange });
  servers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const post = (path: string, body: unknown) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const patch = (path: string, body: unknown, cookie?: string) => request(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });

  async function identity(response: Response): Promise<{ memberId: number; cookie: string }> {
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    const { member } = await response.json();
    return { memberId: member.id, cookie: cookie! };
  }
  const add = async (fields: Record<string, unknown> = {}) => identity(
    await post(`/api/families/${familyKey}/members`, { ...validMember, ...fields }),
  );
  const secondDevice = async (memberId: number) => identity(
    await post(`/api/families/${familyKey}/devices`, { memberId }),
  );

  return { add, secondDevice, request, patch, familyKey };
}

async function error(response: Response, status: number, code: string, field: string | null) {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: { code, field } });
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

/** Opens the SSE stream and returns a helper that resolves once the next
 * non-ping frame arrives, asserting it is exactly `event: changed`. */
async function openChangedStream(
  request: (path: string, init?: RequestInit) => Promise<Response>,
  cookie: string,
) {
  const controller = new AbortController();
  controllers.push(controller);
  const response = await within(request("/api/events", { headers: { Cookie: cookie }, signal: controller.signal }), 1_000);
  expect(response.status).toBe(200);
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

const controllers: AbortController[] = [];

afterEach(async () => {
  while (controllers.length) controllers.pop()!.abort();
  while (servers.length) await servers.pop()!.stop(true);
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("PATCH /api/members/:memberId", () => {
  test("requires a joined device", async () => {
    const f = fixture();
    const owner = await f.add();
    for (const cookie of [undefined, "toggle_device=unknown"]) {
      await error(await f.patch(`/api/members/${owner.memberId}`, { name: "New" }, cookie), 401, "NO_ACCESS", null);
    }
  });

  test("404s an unknown or non-integer member id before checking ownership", async () => {
    const f = fixture();
    const owner = await f.add();
    for (const id of ["999999", "abc", "1.5", "-1", "1e2"]) {
      await error(await f.patch(`/api/members/${id}`, { name: "New" }, owner.cookie), 404, "MEMBER_NOT_FOUND", "memberId");
    }
  });

  test("403s a device that patches a different member", async () => {
    const f = fixture();
    const owner = await f.add();
    const other = await f.add({ name: "Bình" });
    await error(await f.patch(`/api/members/${other.memberId}`, { name: "New" }, owner.cookie), 403, "NOT_YOU", "memberId");
  });

  test("422s an empty body with NOTHING_TO_CHANGE", async () => {
    const f = fixture();
    const owner = await f.add();
    await error(await f.patch(`/api/members/${owner.memberId}`, {}, owner.cookie), 422, "NOTHING_TO_CHANGE", null);
  });

  for (const [name, fields, code, field] of [
    ["empty name", { name: "   " }, "NAME_EMPTY", "name"],
    ["25 code point name", { name: "ờ".repeat(25) }, "NAME_TOO_LONG", "name"],
    ["unsupported color", { color: "#ffffff" }, "COLOR_INVALID", "color"],
    ["unsupported emoji", { emoji: "🐶" }, "EMOJI_INVALID", "emoji"],
    ["unsupported language", { language: "fr" }, "LANGUAGE_INVALID", "language"],
  ] as const) {
    test(`rejects ${name} with its documented field error`, async () => {
      const f = fixture();
      const owner = await f.add();
      await error(await f.patch(`/api/members/${owner.memberId}`, fields, owner.cookie), 422, code, field);
    });
  }

  test("409s a name already taken by another member", async () => {
    const f = fixture();
    const owner = await f.add();
    await f.add({ name: "Bình" });
    await error(await f.patch(`/api/members/${owner.memberId}`, { name: "Bình" }, owner.cookie), 409, "NAME_TAKEN", "name");
  });

  test("allows renaming to the same name in a different case, since it ignores the caller's own current name", async () => {
    const f = fixture();
    const owner = await f.add({ name: "anh" });
    const response = await f.patch(`/api/members/${owner.memberId}`, { name: "Anh" }, owner.cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ member: { id: owner.memberId, name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "manager" } });
  });

  test("changes one field at a time, returns the full member, and emits SSE changed", async () => {
    const f = fixture();
    const owner = await f.add();
    const stream = await openChangedStream(f.request, owner.cookie);

    const nameRes = await f.patch(`/api/members/${owner.memberId}`, { name: "Ánh" }, owner.cookie);
    expect(nameRes.status).toBe(200);
    expect(await nameRes.json()).toEqual({ member: { id: owner.memberId, name: "Ánh", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "manager" } });
    await stream.changed();

    const colorRes = await f.patch(`/api/members/${owner.memberId}`, { color: "#BFD7F2" }, owner.cookie);
    expect(await colorRes.json()).toEqual({ member: { id: owner.memberId, name: "Ánh", color: "#BFD7F2", emoji: "🌸", language: "vi", role: "manager" } });
    await stream.changed();

    const emojiRes = await f.patch(`/api/members/${owner.memberId}`, { emoji: "🐻" }, owner.cookie);
    expect(await emojiRes.json()).toEqual({ member: { id: owner.memberId, name: "Ánh", color: "#BFD7F2", emoji: "🐻", language: "vi", role: "manager" } });
    await stream.changed();

    const langRes = await f.patch(`/api/members/${owner.memberId}`, { language: "en" }, owner.cookie);
    expect(await langRes.json()).toEqual({ member: { id: owner.memberId, name: "Ánh", color: "#BFD7F2", emoji: "🐻", language: "en", role: "manager" } });
    await stream.changed();
  });

  test("changes several fields at once in a single call", async () => {
    const f = fixture();
    const owner = await f.add();
    const response = await f.patch(`/api/members/${owner.memberId}`, {
      name: "Minh Anh", color: "#D9CCF0", emoji: "🎸", language: "en",
    }, owner.cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      member: { id: owner.memberId, name: "Minh Anh", color: "#D9CCF0", emoji: "🎸", language: "en", role: "manager" },
    });
  });

  test("a rejected patch leaves the stored member unchanged", async () => {
    const f = fixture();
    const owner = await f.add();
    await error(await f.patch(`/api/members/${owner.memberId}`, { name: "" }, owner.cookie), 422, "NAME_EMPTY", "name");
    const today = await f.request("/api/today", { headers: { Cookie: owner.cookie } });
    const { members } = await today.json();
    // The first joiner owns a fresh family, so they are a manager.
    expect(members).toEqual([{ id: owner.memberId, name: "An", color: "#F4C6D3", emoji: "🌸", role: "manager", removed: false, alertsOff: true }]);
  });

  test("any of the caller's devices may patch their own member", async () => {
    const f = fixture();
    const owner = await f.add();
    const otherDevice = await f.secondDevice(owner.memberId);
    const response = await f.patch(`/api/members/${owner.memberId}`, { name: "New" }, otherDevice.cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ member: { id: owner.memberId, name: "New", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "manager" } });
  });

  test("unsupported methods on the route get a structured 404", async () => {
    const f = fixture();
    const owner = await f.add();
    for (const method of ["GET", "PUT", "POST"]) {
      await error(await f.request(`/api/members/${owner.memberId}`, {
        method, headers: { Cookie: owner.cookie },
      }), 404, "NOT_FOUND", null);
    }
  });
});
