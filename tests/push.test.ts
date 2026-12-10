import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webpush from "web-push";

import {
  getDeviceByKey,
  insertChore,
  insertDevice,
  insertMember,
  openDb,
  setDevicePush,
} from "../src/db";
import { createPusher, vapidSubject } from "../src/push";
import { startServer } from "../src/server";
import { runSetup } from "../src/setup";
import { setNowOverride } from "../src/time";

const MORNING = Date.UTC(2026, 8, 27, 0, 12);
const EVENING = Date.UTC(2026, 8, 27, 12, 5);
const TODAY = "2026-09-27";
const directories: string[] = [];
const appServers: ReturnType<typeof startServer>[] = [];
const pushServices: FakePushService[] = [];

type Identity = { memberId: number; cookie: string; deviceKey: string };
type Payload = { title: string; body: string; tag: string };
type Reply = number | "hang" | { status: number; delayMs: number };
type Receiver = {
  privateKey: CryptoKey;
  publicKey: Buffer;
  auth: Buffer;
  replies: Reply[];
};
type RecordedRequest = {
  device: string;
  headers: Headers;
  payload: Payload;
};

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function hmac(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

async function decrypt(body: Buffer, receiver: Receiver): Promise<Payload> {
  const salt = body.subarray(0, 16);
  const keyLength = body.readUInt8(20);
  const senderPublicKeyRaw = body.subarray(21, 21 + keyLength);
  const ciphertext = body.subarray(21 + keyLength);
  const senderPublicKey = await crypto.webcrypto.subtle.importKey(
    "raw",
    senderPublicKeyRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const sharedSecret = Buffer.from(await crypto.webcrypto.subtle.deriveBits(
    { name: "ECDH", public: senderPublicKey },
    receiver.privateKey,
    256,
  ));
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    receiver.publicKey,
    senderPublicKeyRaw,
  ]);
  const authPrk = hmac(receiver.auth, sharedSecret);
  const ikm = hmac(authPrk, Buffer.concat([keyInfo, Buffer.from([1])])).subarray(0, 32);
  const prk = hmac(salt, ikm);
  const cek = hmac(
    prk,
    Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\0"), Buffer.from([1])]),
  ).subarray(0, 16);
  const nonce = hmac(
    prk,
    Buffer.concat([Buffer.from("Content-Encoding: nonce\0"), Buffer.from([1])]),
  ).subarray(0, 12);
  const tag = ciphertext.subarray(-16);
  const decipher = crypto.createDecipheriv("aes-128-gcm", cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([
    decipher.update(ciphertext.subarray(0, -16)),
    decipher.final(),
  ]);
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0) end -= 1;
  expect(padded[end - 1]).toBe(2);
  return JSON.parse(padded.subarray(0, end - 1).toString("utf8"));
}

class FakePushService {
  readonly server: Bun.Server<undefined>;
  readonly receivers = new Map<string, Receiver>();
  readonly requests: RecordedRequest[] = [];
  // Bun's server.stop(true) can wait forever on a handler that never settles.
  readonly hung: Array<(response: Response) => void> = [];

  private constructor() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const device = decodeURIComponent(new URL(request.url).pathname.slice(1));
        const receiver = this.receivers.get(device);
        if (!receiver) return new Response(null, { status: 404 });
        const payload = await decrypt(Buffer.from(await request.arrayBuffer()), receiver);
        const reply = receiver.replies.shift() ?? 201;
        if (reply === "hang") {
          this.requests.push({ device, headers: new Headers(request.headers), payload });
          return new Promise<Response>((resolve) => this.hung.push(resolve));
        }
        if (typeof reply !== "number") await Bun.sleep(reply.delayMs);
        this.requests.push({ device, headers: new Headers(request.headers), payload });
        return new Response(null, { status: typeof reply === "number" ? reply : reply.status });
      },
    });
  }

  static start(): FakePushService {
    const service = new FakePushService();
    pushServices.push(service);
    return service;
  }

  async subscription(device: string, replies: Reply[] = []) {
    const keyPair = await crypto.webcrypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const receiver: Receiver = {
      privateKey: keyPair.privateKey,
      publicKey: Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey)),
      auth: Buffer.from(crypto.webcrypto.getRandomValues(new Uint8Array(16))),
      replies: [...replies],
    };
    this.receivers.set(device, receiver);
    return {
      endpoint: new URL(`/${encodeURIComponent(device)}`, this.server.url).toString(),
      keys: {
        p256dh: base64url(receiver.publicKey),
        auth: base64url(receiver.auth),
      },
    };
  }

  for(device: string): RecordedRequest[] {
    return this.requests.filter((request) => request.device === device);
  }

  async waitForCount(count: number, timeoutMs = 1_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (this.requests.length < count) {
      if (performance.now() >= deadline) {
        throw new Error(`Expected ${count} push requests, received ${this.requests.length}`);
      }
      await Bun.sleep(5);
    }
  }
}

function fixture(options: { test?: boolean; retryDelayMs?: number; timeoutMs?: number; startAt?: number | null; mail?: Parameters<typeof startServer>[0]["mail"]; openSignup?: boolean } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  // A fresh family has no chores: add one so slots 1 (07:00) and 2 (19:00) exist.
  const seed = openDb(dataDir);
  insertChore(seed, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00", "19:00"]);
  seed.close();
  // The server ticks at start: run that tick on the test's day, not the real one.
  setNowOverride(options.startAt === undefined ? MORNING : options.startAt);
  const server = startServer({
    dataDir,
    port: 0,
    test: options.test ?? true,
    push: {
      retryDelayMs: options.retryDelayMs ?? 50,
      timeoutMs: options.timeoutMs ?? 500,
    },
    mail: options.mail,
    openSignup: options.openSignup,
    visitorHeader: "x-real-ip",
  });
  appServers.push(server);
  const request = (path: string, init?: RequestInit) => fetch(new URL(path, server.url), init);
  const json = (path: string, method: string, body: unknown, cookie?: string) => request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  async function joinMember(name: string, language: "en" | "vi"): Promise<Identity> {
    const response = await json(`/api/families/${familyKey}/members`, "POST", {
      name,
      color: "#F4C6D3",
      emoji: "🌸",
      language,
    });
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const deviceKey = cookie.split("=")[1]!;
    const { member } = await response.json();
    return { memberId: member.id, cookie, deviceKey };
  }
  async function joinDevice(memberId: number): Promise<Identity> {
    const response = await json(`/api/families/${familyKey}/devices`, "POST", { memberId });
    expect(response.status).toBe(201);
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const deviceKey = cookie.split("=")[1]!;
    return { memberId, cookie, deviceKey };
  }
  const subscribe = (identity: Identity, subscription: unknown) => json(
    "/api/devices/current/push-subscription",
    "PUT",
    subscription,
    identity.cookie,
  );
  const mark = (identity: Identity, method: "PUT" | "DELETE", slotId = 1) => request(
    `/api/marks/${TODAY}/${slotId}`,
    { method, headers: { Cookie: identity.cookie } },
  );
  const today = (identity: Identity) => request("/api/today", {
    headers: { Cookie: identity.cookie },
  });
  const clock = (value: number) => json("/__test/now", "PUT", { now: value });
  const db = () => new Database(join(dataDir, "toggle.sqlite"));
  return { dataDir, familyKey, server, request, json, joinMember, joinDevice, subscribe, mark, today, clock, db };
}

async function settle(server: ReturnType<typeof startServer>): Promise<void> {
  await Bun.sleep(5);
  await server.pusher.idle();
}

async function apiError(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({
    error: { code: status === 401 ? "NO_ACCESS" : "SUBSCRIPTION_INVALID", field: status === 401 ? null : "endpoint" },
  });
}

afterEach(async () => {
  while (appServers.length) await appServers.pop()!.stop(true);
  while (pushServices.length) {
    const service = pushServices.pop()!;
    for (const release of service.hung.splice(0)) release(new Response(null, { status: 503 }));
    await service.server.stop(true);
  }
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("push alerts", () => {
  test("a newer-day event does not discard a past-dated event's retry", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-past-retry-"));
    const originalFetch = globalThis.fetch;
    let db: Database | undefined;
    let pusher: ReturnType<typeof createPusher> | undefined;
    try {
      runSetup(dataDir);
      db = openDb(dataDir);
      insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
      const receiver = insertMember(db, {
        familyId: 1,
        name: "Bình", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "member", removedAt: null, createdAt: 1,
      });
      if (!receiver.ok) throw new Error("Could not create push test member");
      const device = insertDevice(db, { memberId: receiver.member.id, deviceKey: "receiver", createdAt: 2 });
      const keyPair = await crypto.webcrypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
      );
      setDevicePush(db, device.id, {
        endpoint: "https://push.example/past-retry",
        p256dh: base64url(Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey))),
        auth: base64url(crypto.webcrypto.getRandomValues(new Uint8Array(16))),
      });
      let requests = 0;
      globalThis.fetch = async () => new Response(null, { status: ++requests === 1 ? 503 : 201 });
      pusher = createPusher({ db, retryDelayMs: 25, timeoutMs: 100, log: () => {} });
      const facts = {
        slotId: 1, choreId: 1, choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      };
      pusher.send({ kind: "overdue", date: "2026-09-27", days: 1, ...facts });
      while (requests < 1) await Bun.sleep(1);
      pusher.send({ kind: "reminder", date: "2026-09-28", ...facts });
      await pusher.idle();
      expect(requests).toBe(3);
    } finally {
      pusher?.close();
      db?.close();
      globalThis.fetch = originalFetch;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("overdue alerts use singular and plural copy in each language, skip mutes, and retry past-dated events", async () => {
    setNowOverride(Date.parse("2026-09-27T06:00:00+07:00"));
    const service = FakePushService.start();
    const f = fixture({ startAt: Date.parse("2026-09-27T06:00:00+07:00") });
    const en = await f.joinMember("Anh", "en");
    const vi = await f.joinMember("Bình", "vi");
    const muted = await f.joinMember("Chi", "en");
    const db = f.db();
    try {
      db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64 WHERE id = 1");
      db.run("INSERT INTO mute(memberId, choreId) VALUES (?, 1)", [muted.memberId]);
    } finally { db.close(); }
    await f.clock(Date.parse("2026-09-27T07:00:00+07:00"));
    await settle(f.server);
    await f.subscribe(en, await service.subscription("en", [503, 201]));
    await f.subscribe(vi, await service.subscription("vi"));
    await f.subscribe(muted, await service.subscription("muted"));

    await f.clock(Date.parse("2026-09-28T07:00:00+07:00"));
    await settle(f.server);
    expect(service.for("en").map((request) => request.payload)).toEqual([
      { title: "DoneYet", body: "⚠️ 🐕 Cho chó ăn (7:00) is 1 day late", tag: "2026-09-27-1" },
      { title: "DoneYet", body: "⚠️ 🐕 Cho chó ăn (7:00) is 1 day late", tag: "2026-09-27-1" },
    ]);
    expect(service.for("vi").map((request) => request.payload.body)).toEqual(["⚠️ 🐕 Cho chó ăn (7:00) đã trễ 1 ngày"]);
    expect(service.for("muted")).toEqual([]);
    await f.clock(Date.parse("2026-09-29T07:00:00+07:00"));
    await settle(f.server);
    expect(service.for("en").at(-1)?.payload.body).toBe("⚠️ 🐕 Cho chó ăn (7:00) is 2 days late");
    expect(service.for("vi").at(-1)?.payload.body).toBe("⚠️ 🐕 Cho chó ăn (7:00) đã trễ 2 ngày");
    expect(service.for("muted")).toEqual([]);
  });

  test("an all-day chore's alerts say All day in place of a time", async () => {
    const service = FakePushService.start();
    const f = fixture({ startAt: Date.parse("2026-09-27T06:00:00+07:00") });
    const en = await f.joinMember("Anh", "en");
    const vi = await f.joinMember("Bình", "vi");
    const db = f.db();
    try {
      db.run("UPDATE chore SET scheduleKind = 'weekdays', weekdays = 64, allDay = 1 WHERE id = 1");
      db.run("UPDATE slot SET removedAt = 1 WHERE id = 2");
      db.run("UPDATE slot SET time = '08:00' WHERE id = 1");
    } finally { db.close(); }
    await f.subscribe(en, await service.subscription("en"));
    await f.subscribe(vi, await service.subscription("vi"));
    await f.clock(Date.parse("2026-09-27T08:00:00+07:00"));
    await settle(f.server);
    expect(service.for("en").map((request) => request.payload.body)).toEqual(["⏰ Time for 🐕 Cho chó ăn (All\u00a0day)"]);
    expect(service.for("vi").map((request) => request.payload.body)).toEqual(["⏰ Đến giờ 🐕 Cho chó ăn (Cả\u00a0ngày)"]);
  });

  test("a private chore alerts only its creator, for every alert kind", async () => {
    const service = FakePushService.start();
    const f = fixture({ startAt: Date.parse("2026-09-27T06:00:00+07:00") });
    const creator = await f.joinMember("Anh", "en");
    const other = await f.joinMember("Bình", "en");
    const manager = await f.joinMember("Papa", "en");
    const db = f.db();
    try {
      db.run("UPDATE member SET role = 'manager' WHERE id = ?", [manager.memberId]);
      db.run("UPDATE chore SET private = 1, createdBy = ? WHERE id = 1", [creator.memberId]);
    } finally { db.close(); }
    await f.subscribe(creator, await service.subscription("creator"));
    await f.subscribe(other, await service.subscription("other"));
    await f.subscribe(manager, await service.subscription("manager"));

    const facts = { date: TODAY, slotId: 1, choreId: 1, choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00" };
    for (const kind of ["reminder", "late"] as const) f.server.pusher.send({ kind, ...facts });
    f.server.pusher.send({ kind: "overdue", days: 2, ...facts });
    await settle(f.server);
    expect(service.for("creator")).toHaveLength(3);
    expect(service.for("other")).toEqual([]);
    expect(service.for("manager")).toEqual([]);

    // The creator's own done and undo reach nobody: everyone else is shut out.
    await f.clock(Date.parse("2026-09-27T07:10:00+07:00"));
    expect((await f.mark(creator, "PUT")).status).toBe(201);
    expect((await f.mark(creator, "DELETE")).status).toBe(204);
    for (const kind of ["done", "undone"] as const) {
      f.server.pusher.send({ kind, memberId: other.memberId, markedAt: 1, ...facts });
    }
    await settle(f.server);
    expect(service.for("other")).toEqual([]);
    expect(service.for("manager")).toEqual([]);
    // The 07:10 tick's real reminder and events naming another marker reach only the creator.
    expect(service.for("creator")).toHaveLength(6);
  });

  test("drops a retry after the receiver creates a newer slot event and cancels response bodies", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-unit-"));
    const originalFetch = globalThis.fetch;
    let db: Database | undefined;
    let pusher: ReturnType<typeof createPusher> | undefined;
    try {
      runSetup(dataDir);
      db = openDb(dataDir);
      insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
      const marker = insertMember(db, {
        familyId: 1,
        name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
      });
      const receiver = insertMember(db, {
        familyId: 1,
        name: "Bình", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "member", removedAt: null, createdAt: 2,
      });
      if (!marker.ok || !receiver.ok) throw new Error("Could not create push test members");
      const device = insertDevice(db, {
        memberId: receiver.member.id, deviceKey: "receiver", createdAt: 3,
      });
      const keyPair = await crypto.webcrypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
      );
      setDevicePush(db, device.id, {
        endpoint: "https://push.example/message",
        p256dh: base64url(Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey))),
        auth: base64url(crypto.webcrypto.getRandomValues(new Uint8Array(16))),
      });
      const requests: RequestInit[] = [];
      let cancelledBodies = 0;
      globalThis.fetch = async (_input, init) => {
        requests.push(init ?? {});
        return new Response(new ReadableStream({
          cancel() {
            cancelledBodies += 1;
          },
        }), { status: requests.length === 1 ? 503 : 201 });
      };
      pusher = createPusher({ db, retryDelayMs: 25, timeoutMs: 100, log: () => {} });
      const event = {
        date: TODAY, slotId: 1, choreId: 1, memberId: marker.member.id, markedAt: MORNING,
        choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      };
      pusher.send({ kind: "undone", ...event });
      while (requests.length < 1) await Bun.sleep(1);
      pusher.send({ kind: "done", ...event, memberId: receiver.member.id });
      await pusher.idle();
      expect(requests).toHaveLength(1);
      expect(cancelledBodies).toBe(1);
    } finally {
      pusher?.close();
      db?.close();
      globalThis.fetch = originalFetch;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("a deleted device gets no retry request and logs gone", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-gone-"));
    const originalFetch = globalThis.fetch;
    let db: Database | undefined;
    let pusher: ReturnType<typeof createPusher> | undefined;
    try {
      runSetup(dataDir);
      db = openDb(dataDir);
      insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
      const marker = insertMember(db, {
        familyId: 1,
        name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
      });
      const receiver = insertMember(db, {
        familyId: 1,
        name: "Bình", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "member", removedAt: null, createdAt: 2,
      });
      if (!marker.ok || !receiver.ok) throw new Error("Could not create push test members");
      const device = insertDevice(db, {
        memberId: receiver.member.id, deviceKey: "receiver", createdAt: 3,
      });
      const keyPair = await crypto.webcrypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
      );
      const endpoint = "https://push.example/removed";
      setDevicePush(db, device.id, {
        endpoint,
        p256dh: base64url(Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey))),
        auth: base64url(crypto.webcrypto.getRandomValues(new Uint8Array(16))),
      });
      let requests = 0;
      const logs: string[] = [];
      globalThis.fetch = async () => {
        requests += 1;
        db!.query("DELETE FROM device WHERE id = ?").run(device.id);
        return new Response(null, { status: 503 });
      };
      pusher = createPusher({ db, retryDelayMs: 25, timeoutMs: 100, log: (message) => logs.push(message) });
      pusher.send({
        kind: "done", date: TODAY, slotId: 1, choreId: 1, memberId: marker.member.id,
        markedAt: MORNING, choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      });
      await pusher.idle();
      expect(requests).toBe(1);
      expect(logs).toContain(`PUSH_RETRY_DROPPED gone ${endpoint}`);
    } finally {
      pusher?.close();
      db?.close();
      globalThis.fetch = originalFetch;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("a retry is dropped once the chore turns private to someone else", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-private-"));
    const originalFetch = globalThis.fetch;
    let db: Database | undefined;
    let pusher: ReturnType<typeof createPusher> | undefined;
    try {
      runSetup(dataDir);
      db = openDb(dataDir);
      const marker = insertMember(db, {
        familyId: 1,
        name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
      });
      const receiver = insertMember(db, {
        familyId: 1,
        name: "Bình", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "member", removedAt: null, createdAt: 2,
      });
      if (!marker.ok || !receiver.ok) throw new Error("Could not create push test members");
      insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
      const device = insertDevice(db, {
        memberId: receiver.member.id, deviceKey: "receiver", createdAt: 3,
      });
      const keyPair = await crypto.webcrypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
      );
      const endpoint = "https://push.example/private";
      setDevicePush(db, device.id, {
        endpoint,
        p256dh: base64url(Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey))),
        auth: base64url(crypto.webcrypto.getRandomValues(new Uint8Array(16))),
      });
      let requests = 0;
      const logs: string[] = [];
      globalThis.fetch = async () => {
        requests += 1;
        db!.query("UPDATE chore SET private = 1, createdBy = ? WHERE id = 1").run(marker.member.id);
        return new Response(null, { status: 503 });
      };
      pusher = createPusher({ db, retryDelayMs: 25, timeoutMs: 100, log: (message) => logs.push(message) });
      pusher.send({
        kind: "done", date: TODAY, slotId: 1, choreId: 1, memberId: marker.member.id,
        markedAt: MORNING, choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      });
      await pusher.idle();
      expect(requests).toBe(1);
      expect(logs).toContain(`PUSH_RETRY_DROPPED unwanted ${endpoint}`);
    } finally {
      pusher?.close();
      db?.close();
      globalThis.fetch = originalFetch;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("a deleted device gets no first request and logs gone", async () => {
    const service = FakePushService.start();
    const logs: string[] = [];
    const originalError = console.error;
    console.error = (message: unknown) => logs.push(String(message));
    try {
      const f = fixture();
      await f.clock(MORNING);
      const marker = await f.joinMember("Anh", "en");
      const earlier = await f.joinMember("Bình", "vi");
      const receiver = await f.joinMember("Chi", "en");
      await f.subscribe(earlier, await service.subscription("slow", ["hang"]));
      const subscription = await service.subscription("removed");
      await f.subscribe(receiver, subscription);

      expect((await f.mark(marker, "PUT")).status).toBe(201);
      await service.waitForCount(1);
      const db = f.db();
      try {
        db.query("DELETE FROM device WHERE deviceKey = ?").run(receiver.deviceKey);
      } finally {
        db.close();
      }
      service.hung.shift()!(new Response(null, { status: 201 }));
      await settle(f.server);

      expect(service.for("slow")).toHaveLength(1);
      expect(service.for("removed")).toHaveLength(0);
      expect(logs).toContain(`PUSH_RETRY_DROPPED gone ${subscription.endpoint}`);
    } finally {
      console.error = originalError;
    }
  });

  test("encrypts localized mark alerts with the required Web Push headers and excludes every marker device", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anhPhone = await f.joinMember("Anh", "en");
    const anhTablet = await f.joinDevice(anhPhone.memberId);
    const binh = await f.joinMember("Bình", "vi");
    const chi = await f.joinMember("Chi", "vi");
    expect((await f.subscribe(anhPhone, await service.subscription("anh-phone"))).status).toBe(204);
    expect((await f.subscribe(anhTablet, await service.subscription("anh-tablet"))).status).toBe(204);
    expect((await f.subscribe(binh, await service.subscription("binh"))).status).toBe(204);
    expect((await f.subscribe(chi, await service.subscription("chi"))).status).toBe(204);

    expect((await f.mark(anhPhone, "PUT")).status).toBe(201);
    await settle(f.server);
    expect(service.requests).toHaveLength(2);
    expect(service.for("anh-phone")).toHaveLength(0);
    expect(service.for("anh-tablet")).toHaveLength(0);
    expect(service.for("binh")[0]!.payload).toEqual({
      title: "DoneYet",
      body: "🐕 Anh đã làm Cho chó ăn (7:00) lúc 7:12",
      tag: "2026-09-27-1",
    });
    const headers = service.for("binh")[0]!.headers;
    expect(headers.get("ttl")).toBe("21600");
    expect(headers.get("urgency")).toBe("high");
    expect(headers.get("topic")).toBe("2026-09-27-1");
    expect(headers.get("authorization")?.startsWith("vapid t=")).toBe(true);
    expect(headers.get("content-encoding")).toBe("aes128gcm");

    // The clock move ticks: the 19:00 reminder reaches every device first.
    await f.clock(EVENING);
    await settle(f.server);
    expect(service.requests).toHaveLength(6);
    expect(service.for("binh").at(-1)!.payload.body).toBe("⏰ Đến giờ 🐕 Cho chó ăn (19:00)");
    expect((await f.mark(binh, "PUT", 2)).status).toBe(201);
    await settle(f.server);
    expect(service.for("anh-phone").at(-1)!.payload).toEqual({
      title: "DoneYet", body: "🐕 Bình did Cho chó ăn (19:00) at 19:05", tag: "2026-09-27-2",
    });
    expect(service.for("anh-tablet").at(-1)!.payload.body).toBe("🐕 Bình did Cho chó ăn (19:00) at 19:05");
    expect(service.for("anh-phone").at(-1)!.headers.get("topic")).toBe("2026-09-27-2");
    expect(service.for("chi").at(-1)!.payload).toEqual({
      title: "DoneYet", body: "🐕 Bình đã làm Cho chó ăn (19:00) lúc 19:05", tag: "2026-09-27-2",
    });
    expect(service.for("chi").at(-1)!.headers.get("topic")).toBe("2026-09-27-2");
    expect(service.for("binh")).toHaveLength(2);
    expect(service.requests).toHaveLength(9);
  });

  test("sends localized undo alerts and sends nothing for joins, repeats, or a lost race", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    const chi = await f.joinMember("Chi", "en");
    await f.subscribe(binh, await service.subscription("binh"));
    await f.subscribe(chi, await service.subscription("chi"));
    await f.joinMember("Dung", "en");
    await settle(f.server);
    expect(service.requests).toHaveLength(0);

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server);
    expect((await f.mark(anh, "PUT")).status).toBe(200);
    expect((await f.mark(binh, "PUT")).status).toBe(409);
    await settle(f.server);
    expect(service.requests).toHaveLength(2);

    expect((await f.mark(anh, "DELETE")).status).toBe(204);
    await settle(f.server);
    expect(service.for("binh").at(-1)!.payload.body).toBe("↩️ Anh đã hoàn tác Cho chó ăn (7:00)");
    expect(service.for("chi").at(-1)!.payload.body).toBe("↩️ Anh undid Cho chó ăn (7:00)");
    expect(service.requests).toHaveLength(4);
  });

  test("clears an expired 410 subscription and reports alerts off", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    await f.subscribe(binh, await service.subscription("binh", [410]));

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server);
    const db = f.db();
    try {
      expect(getDeviceByKey(db, binh.deviceKey)).toMatchObject({
        pushEndpoint: null,
        pushP256dh: null,
        pushAuth: null,
      });
    } finally {
      db.close();
    }
    const today = await f.today(binh);
    expect((await today.json()).me.alertsOn).toBe(false);
  });

  test("keeps a replacement subscription when an old endpoint expires on retry", async () => {
    const service = FakePushService.start();
    const f = fixture({ retryDelayMs: 300 });
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    const stale = await service.subscription("stale", [503, 410]);
    const current = await service.subscription("current");
    await f.subscribe(binh, stale);

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await service.waitForCount(1);
    expect((await f.subscribe(binh, current)).status).toBe(204);
    await settle(f.server);

    expect(service.for("stale")).toHaveLength(2);
    const db = f.db();
    try {
      expect(getDeviceByKey(db, binh.deviceKey)).toMatchObject({
        pushEndpoint: current.endpoint,
        pushP256dh: current.keys.p256dh,
        pushAuth: current.keys.auth,
      });
    } finally {
      db.close();
    }
  });

  test("retries one 503 once but drops a 400 without retrying", async () => {
    const service = FakePushService.start();
    const f = fixture({ retryDelayMs: 50 });
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    const chi = await f.joinMember("Chi", "en");
    await f.subscribe(binh, await service.subscription("retry", [503, 201]));
    await f.subscribe(chi, await service.subscription("drop", [400]));

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server);
    expect(service.for("retry")).toHaveLength(2);
    expect(service.for("drop")).toHaveLength(1);
  });

  test("drops a retry when its device row is deleted", async () => {
    const service = FakePushService.start();
    const logs: string[] = [];
    const originalError = console.error;
    console.error = (message: unknown) => logs.push(String(message));
    try {
      const f = fixture({ retryDelayMs: 300 });
      await f.clock(MORNING);
      const anh = await f.joinMember("Anh", "en");
      const binh = await f.joinMember("Bình", "vi");
      const subscription = await service.subscription("removed", [503, 201]);
      await f.subscribe(binh, subscription);

      expect((await f.mark(anh, "PUT")).status).toBe(201);
      await service.waitForCount(1);
      const db = f.db();
      try {
        db.query("DELETE FROM device WHERE deviceKey = ?").run(binh.deviceKey);
      } finally {
        db.close();
      }
      await settle(f.server);

      expect(service.for("removed")).toHaveLength(1);
      expect(logs).toContain(`PUSH_RETRY_DROPPED gone ${subscription.endpoint}`);
    } finally {
      console.error = originalError;
    }
  });

  test("logs a subscription lookup failure without throwing from send", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-lookup-"));
    let db: Database | undefined;
    let pusher: ReturnType<typeof createPusher> | undefined;
    try {
      runSetup(dataDir);
      db = openDb(dataDir);
      insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
      const marker = insertMember(db, {
        familyId: 1,
        name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
      });
      if (!marker.ok) throw new Error("Could not create marker");
      const logs: string[] = [];
      pusher = createPusher({ db, log: (message) => logs.push(message) });
      db.run("DROP TABLE device");
      expect(() => pusher!.send({
        kind: "done", date: TODAY, slotId: 1, choreId: 1, memberId: marker.member.id,
        markedAt: MORNING, choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      })).not.toThrow();
      expect(logs.some((message) => message.startsWith("PUSH_EVENT_DROPPED "))).toBe(true);
    } finally {
      pusher?.close();
      db?.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("retries a timed-out request exactly once and delivers the retry", async () => {
    const service = FakePushService.start();
    const f = fixture({ retryDelayMs: 50, timeoutMs: 100 });
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    await f.subscribe(binh, await service.subscription("timeout", ["hang", 201]));

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server);

    expect(service.for("timeout")).toHaveLength(2);
    expect(service.for("timeout")[1]!.payload.body).toBe(
      "🐕 Anh đã làm Cho chó ăn (7:00) lúc 7:12",
    );
  });

  test("retries a network error exactly once", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "toggle-push-network-"));
    const originalFetch = globalThis.fetch;
    let db: Database | undefined;
    let pusher: ReturnType<typeof createPusher> | undefined;
    try {
      runSetup(dataDir);
      db = openDb(dataDir);
      insertChore(db, { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: 1 }, ["07:00"]);
      const marker = insertMember(db, {
        familyId: 1,
        name: "Anh", color: "#F4C6D3", emoji: "🌸", language: "en", role: "member", removedAt: null, createdAt: 1,
      });
      const receiver = insertMember(db, {
        familyId: 1,
        name: "Bình", color: "#F4C6D3", emoji: "🌸", language: "vi", role: "member", removedAt: null, createdAt: 2,
      });
      if (!marker.ok || !receiver.ok) throw new Error("Could not create push test members");
      const device = insertDevice(db, {
        memberId: receiver.member.id, deviceKey: "receiver", createdAt: 3,
      });
      const keyPair = await crypto.webcrypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
      );
      setDevicePush(db, device.id, {
        endpoint: "http://127.0.0.1:1/message",
        p256dh: base64url(Buffer.from(await crypto.webcrypto.subtle.exportKey("raw", keyPair.publicKey))),
        auth: base64url(crypto.webcrypto.getRandomValues(new Uint8Array(16))),
      });
      let requests = 0;
      globalThis.fetch = async (input, init) => {
        requests += 1;
        return originalFetch(input, init);
      };
      pusher = createPusher({ db, retryDelayMs: 25, timeoutMs: 100, log: () => {} });

      pusher.send({
        kind: "done", date: TODAY, slotId: 1, choreId: 1, memberId: marker.member.id, markedAt: MORNING,
        choreName: "Cho chó ăn", choreEmoji: "🐕", slotTime: "07:00",
      });
      await pusher.idle();

      expect(requests).toBe(2);
    } finally {
      pusher?.close();
      db?.close();
      globalThis.fetch = originalFetch;
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("drops a stale retry when the receiver creates a newer event for the slot", async () => {
    const service = FakePushService.start();
    const f = fixture({ retryDelayMs: 300 });
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server); // the first alert goes out before Bình subscribes
    await f.subscribe(binh, await service.subscription("binh", [503, 201]));

    expect((await f.mark(anh, "DELETE")).status).toBe(204);
    await service.waitForCount(1);
    expect((await f.mark(binh, "PUT")).status).toBe(201);
    await settle(f.server);
    expect(service.for("binh").map((request) => request.payload.body)).toEqual([
      "↩️ Anh đã hoàn tác Cho chó ăn (7:00)",
    ]);
  });

  test("delivers mark, undo, mark in saved order when the first reply is slow", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    await f.subscribe(binh, await service.subscription("binh", [
      { status: 201, delayMs: 50 }, 201, 201,
    ]));

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    expect((await f.mark(anh, "DELETE")).status).toBe(204);
    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server);
    expect(service.for("binh").map((request) => request.payload.body)).toEqual([
      "🐕 Anh đã làm Cho chó ăn (7:00) lúc 7:12",
      "↩️ Anh đã hoàn tác Cho chó ăn (7:00)",
      "🐕 Anh đã làm Cho chó ăn (7:00) lúc 7:12",
    ]);
  });

  test("returns the mark reply while a push request is still hanging", async () => {
    const service = FakePushService.start();
    const f = fixture({ timeoutMs: 100, retryDelayMs: 50 });
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    await f.subscribe(binh, await service.subscription("binh", ["hang", "hang"]));

    const response = await f.mark(anh, "PUT");
    expect(response.status).toBe(201);
    await service.waitForCount(1);
    const state = await Promise.race([
      f.server.pusher.idle().then(() => "idle"),
      Bun.sleep(25).then(() => "busy"),
    ]);
    expect(state).toBe("busy");
  });

  test("sends localized reminder and late alerts to everyone, and skips a muted member for all four kinds", async () => {
    const service = FakePushService.start();
    const f = fixture();
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    const chi = await f.joinMember("Chi", "vi");
    await f.subscribe(anh, await service.subscription("anh"));
    await f.subscribe(binh, await service.subscription("binh"));
    await f.subscribe(chi, await service.subscription("chi"));
    const db = f.db();
    try {
      db.query("INSERT INTO mute (memberId, choreId) VALUES (?, 1)").run(binh.memberId);
    } finally {
      db.close();
    }

    await f.clock(Date.UTC(2026, 8, 27, 12, 0)); // 19:00
    await settle(f.server);
    await f.clock(Date.UTC(2026, 8, 27, 13, 0)); // 20:00
    await settle(f.server);
    await f.clock(Date.UTC(2026, 8, 27, 13, 5)); // 20:05
    expect((await f.mark(chi, "PUT", 2)).status).toBe(201);
    await settle(f.server);
    expect((await f.mark(chi, "DELETE", 2)).status).toBe(204);
    await settle(f.server);

    // The 7:00 slot's catch-up late alert also fires at 19:00; look at the 19:00 slot only.
    const evening = (device: string) => service.for(device).filter((r) => r.payload.tag === "2026-09-27-2");
    expect(evening("anh").map((r) => r.payload)).toEqual([
      { title: "DoneYet", body: "⏰ Time for 🐕 Cho chó ăn (19:00)", tag: "2026-09-27-2" },
      { title: "DoneYet", body: "⚠️ Still not done: 🐕 Cho chó ăn (19:00)", tag: "2026-09-27-2" },
      { title: "DoneYet", body: "🐕 Chi did Cho chó ăn (19:00) at 20:05", tag: "2026-09-27-2" },
      { title: "DoneYet", body: "↩️ Chi undid Cho chó ăn (19:00)", tag: "2026-09-27-2" },
    ]);
    expect(evening("chi").map((r) => r.payload.body)).toEqual([
      "⏰ Đến giờ 🐕 Cho chó ăn (19:00)",
      "⚠️ Vẫn chưa làm: 🐕 Cho chó ăn (19:00)",
    ]);
    expect(evening("chi").map((r) => r.headers.get("topic"))).toEqual(["2026-09-27-2", "2026-09-27-2"]);
    // The 7:00 slot's catch-up late alert went out at 19:00, but not to the muted member.
    expect(service.for("anh").some((r) => r.payload.body === "⚠️ Still not done: 🐕 Cho chó ăn (7:00)")).toBe(true);
    expect(service.for("binh")).toHaveLength(0);
  });

  test("a second server on the same file sends nothing already claimed", async () => {
    const service = FakePushService.start();
    const f = fixture();
    const anh = await f.joinMember("Anh", "en");
    await f.subscribe(anh, await service.subscription("anh"));
    await f.clock(Date.UTC(2026, 8, 27, 1, 0)); // 08:00: the 07:00 late alert
    await settle(f.server);
    expect(service.requests.map((r) => r.payload.body)).toEqual(["⚠️ Still not done: 🐕 Cho chó ăn (7:00)"]);

    const second = startServer({ dataDir: f.dataDir, port: 0, test: true });
    appServers.push(second);
    second.reminders.tick();
    await settle(second);
    await settle(f.server);
    expect(service.requests).toHaveLength(1);
  });

  test("a test server started on the real clock still alerts after the clock moves to an earlier day", async () => {
    const service = FakePushService.start();
    const f = fixture({ startAt: null });
    const anh = await f.joinMember("Anh", "en");
    await f.subscribe(anh, await service.subscription("anh"));
    await f.clock(Date.UTC(2026, 8, 20, 0, 0)); // 2026-09-20 07:00, before the real date
    await settle(f.server);
    expect(service.requests.map((r) => r.payload)).toEqual([
      { title: "DoneYet", body: "⏰ Time for 🐕 Cho chó ăn (7:00)", tag: "2026-09-20-1" },
    ]);
  });

  test("reads each receiving member's current language when an event is sent", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    await f.subscribe(binh, await service.subscription("binh"));

    expect((await f.mark(anh, "PUT")).status).toBe(201);
    await settle(f.server);
    const db = f.db();
    try {
      db.query("UPDATE member SET language = 'en' WHERE id = ?").run(binh.memberId);
    } finally {
      db.close();
    }
    expect((await f.mark(anh, "PUT", 2)).status).toBe(201);
    await settle(f.server);
    expect(service.for("binh").map((request) => request.payload.body)).toEqual([
      "🐕 Anh đã làm Cho chó ăn (7:00) lúc 7:12",
      "🐕 Anh did Cho chó ăn (19:00) at 7:12",
    ]);
  });

  test("alerts a member's phones when a manager makes or unmakes them a manager, once per change", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "en");
    const binh = await f.joinMember("Bình", "vi");
    const chi = await f.joinMember("Chi", "en");
    await f.subscribe(anh, await service.subscription("anh"));
    await f.subscribe(binh, await service.subscription("binh"));
    await f.subscribe(chi, await service.subscription("chi"));
    const setRole = (by: Identity, target: Identity, role: string) =>
      f.json(`/api/members/${target.memberId}`, "PATCH", { role }, by.cookie);

    expect((await setRole(anh, binh, "manager")).status).toBe(200);
    expect((await setRole(anh, binh, "manager")).status).toBe(200);
    await settle(f.server);
    expect(service.for("binh").map((request) => request.payload)).toEqual([
      { title: "DoneYet", body: "⭐ Bạn đã được làm quản lý.", tag: `role-${binh.memberId}` },
    ]);

    expect((await setRole(anh, binh, "member")).status).toBe(200);
    await settle(f.server);
    expect(service.for("binh").at(-1)!.payload.body).toBe("Bạn không còn là quản lý.");
    // Changing your own role alerts nobody.
    expect((await setRole(anh, chi, "manager")).status).toBe(200);
    expect((await setRole(chi, chi, "member")).status).toBe(200);
    await settle(f.server);
    expect(service.for("chi").map((request) => request.payload.body)).toEqual(["⭐ You are now a manager."]);
    expect(service.for("anh")).toHaveLength(0);
    expect(service.for("binh")).toHaveLength(2);
  });
  test("alerts only the first family's owner of a new invite request, once per email", async () => {
    const service = FakePushService.start();
    const f = fixture();
    await f.clock(MORNING);
    const anh = await f.joinMember("Anh", "vi");
    const binh = await f.joinMember("Bình", "en");
    await f.subscribe(anh, await service.subscription("anh"));
    await f.subscribe(binh, await service.subscription("binh"));
    const { code } = await (await f.json("/api/invites", "POST", {}, anh.cookie)).json() as { code: string };
    const started = await f.json(`/api/invites/${code}`, "POST", { familyName: "Nhà Lan", name: "Lan", color: "#F4C6D3", emoji: "🌸", language: "en" });
    expect(started.status).toBe(201);
    const secondOwner = { cookie: started.headers.get("set-cookie")!.split(";")[0]! } as Identity;
    expect((await f.subscribe(secondOwner, await service.subscription("lan"))).status).toBeLessThan(300);
    const ask = (body: Record<string, string>) => f.json("/api/invite-requests", "POST", body);

    expect((await ask({ name: "Lan", email: "lan@example.com" })).status).toBe(202);
    expect((await ask({ name: "Lan", email: "LAN@example.com" })).status).toBe(202);
    expect((await ask({ name: "Bot", email: "bot@example.com", website: "x" })).status).toBe(202);
    await settle(f.server);
    const anhAlerts = service.for("anh").map((request) => request.payload as { body: string; tag: string });
    expect(anhAlerts.filter((alert) => alert.tag.startsWith("invite"))).toEqual([
      { title: "DoneYet", body: "📨 Lan (lan@example.com) muốn có link mời.", tag: "invite-1" },
    ]);
    // The family Lan started from the link is a new family too.
    expect(anhAlerts.filter((alert) => alert.tag.startsWith("new-family-")).map((alert) => alert.body)).toEqual(["🎉 Nhà mới trên DoneYet: Nhà Lan"]);
    expect(service.for("binh")).toHaveLength(0);
    expect(service.for("lan")).toHaveLength(0);
  });
});

test("tells the owner when a request got its link by email", async () => {
  const service = FakePushService.start();
  const f = fixture({ mail: { apiKey: "re_test", fetch: (async () => Response.json({ id: "e1" })) as unknown as typeof fetch } });
  await f.clock(MORNING);
  const anh = await f.joinMember("Anh", "vi");
  await f.subscribe(anh, await service.subscription("anh"));
  expect((await f.json("/api/invite-requests", "POST", { name: "Lan", email: "lan@example.com" })).status).toBe(202);
  await f.server.mailIdle();
  await settle(f.server);
  expect(service.for("anh").map((request) => request.payload)).toEqual([
    { title: "DoneYet", body: "📨 Đã gửi link cho Lan.", tag: "invite-1" },
  ]);
});

test("tells only the first family's owner, in their language, when open sign-up pauses, once an hour", async () => {
  const service = FakePushService.start();
  const f = fixture({ openSignup: true });
  await f.clock(MORNING);
  const anh = await f.joinMember("Anh", "vi");
  const binh = await f.joinMember("Bình", "en");
  await f.subscribe(anh, await service.subscription("anh"));
  await f.subscribe(binh, await service.subscription("binh"));
  const from = (i: number, ip: string) => fetch(new URL("/api/families", f.server.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Real-IP": ip },
    body: JSON.stringify({ familyName: `Fam ${i}`, name: "Lan", color: "#F4C6D3", emoji: "🌸", language: "en" }),
  });
  for (let i = 0; i < 60; i++) expect((await from(i, `198.51.100.${i}`)).status).toBe(201);
  await settle(f.server);
  // Only the owner hears about each new family.
  expect(service.for("anh")).toHaveLength(60);
  expect(service.for("binh")).toHaveLength(0);

  expect((await from(60, "203.0.113.1")).status).toBe(429);
  expect((await from(61, "203.0.113.2")).status).toBe(429);
  await settle(f.server);
  expect(service.for("anh").map((request) => request.payload as { tag: string }).filter((alert) => !alert.tag.startsWith("new-family-"))).toEqual([
    { title: "DoneYet", body: "Tạm dừng lập nhà mới: 60 nhà đã lập trong một giờ qua.", tag: "signups-paused" },
  ]);
  expect(service.for("binh")).toHaveLength(0);
});

describe("push subscription API", () => {
  test("returns the family key and stores then moves a valid endpoint", async () => {
    const service = FakePushService.start();
    const f = fixture();
    const first = await f.joinMember("Anh", "en");
    const second = await f.joinDevice(first.memberId);
    const subscription = await service.subscription("shared");

    const key = await f.request("/api/push-key", { headers: { Cookie: first.cookie } });
    expect(key.status).toBe(200);
    const familyDb = f.db();
    let publicKey = "";
    try {
      publicKey = familyDb.query<{ vapidPublicKey: string }, []>(
        "SELECT vapidPublicKey FROM family WHERE id = 1",
      ).get()!.vapidPublicKey;
    } finally {
      familyDb.close();
    }
    expect(await key.json()).toEqual({ vapidPublicKey: publicKey! });
    expect((await f.subscribe(first, subscription)).status).toBe(204);
    const storedDb = f.db();
    try {
      expect(getDeviceByKey(storedDb, first.deviceKey)).toMatchObject({
        pushEndpoint: subscription.endpoint,
        pushP256dh: subscription.keys.p256dh,
        pushAuth: subscription.keys.auth,
      });
    } finally {
      storedDb.close();
    }
    expect((await f.subscribe(second, subscription)).status).toBe(204);
    const db = f.db();
    try {
      expect(getDeviceByKey(db, first.deviceKey)).toMatchObject({
        pushEndpoint: null,
        pushP256dh: null,
        pushAuth: null,
      });
      expect(getDeviceByKey(db, second.deviceKey)).toMatchObject({
        pushEndpoint: subscription.endpoint,
        pushP256dh: subscription.keys.p256dh,
        pushAuth: subscription.keys.auth,
      });
    } finally {
      db.close();
    }
  });

  test("validates subscription fields, access, and the test-only loopback exception", async () => {
    const f = fixture();
    const anh = await f.joinMember("Anh", "en");
    await apiError(await f.json("/api/devices/current/push-subscription", "PUT", {
      endpoint: "https://push.example/x",
      keys: { p256dh: "key" },
    }, anh.cookie), 422);
    await apiError(await f.json("/api/devices/current/push-subscription", "PUT", {
      endpoint: "http://example.com/x",
      keys: { p256dh: "key", auth: "auth" },
    }, anh.cookie), 422);
    expect((await f.json("/api/devices/current/push-subscription", "PUT", {
      endpoint: "http://127.0.0.1:1/x",
      keys: { p256dh: "key", auth: "auth" },
    }, anh.cookie)).status).toBe(204);
    await apiError(await f.json("/api/devices/current/push-subscription", "PUT", {
      endpoint: "https://push.example/x",
      keys: { p256dh: "key", auth: "auth" },
    }), 401);
    await apiError(await f.request("/api/push-key"), 401);

    const production = fixture({ test: false });
    const member = await production.joinMember("Bình", "vi");
    await apiError(await production.json("/api/devices/current/push-subscription", "PUT", {
      endpoint: "http://127.0.0.1:1/x",
      keys: { p256dh: "key", auth: "auth" },
    }, member.cookie), 422);
  });
});

test("the alert sender's contact is the public address when it is https, else the project's mailto, which push services accept", () => {
  expect(vapidSubject("https://doneyet.me")).toBe("https://doneyet.me");
  expect(vapidSubject("https://chores.example.org")).toBe("https://chores.example.org");
  expect(vapidSubject("http://localhost:3000")).toBe("mailto:hello@doneyet.me");
  expect(vapidSubject("http://192.168.1.5:3400")).toBe("mailto:hello@doneyet.me");
  // web-push itself must take both forms without throwing.
  const keys = webpush.generateVAPIDKeys();
  for (const subject of [vapidSubject("https://doneyet.me"), vapidSubject("http://localhost:3000")]) {
    expect(() => webpush.getVapidHeaders("https://fcm.googleapis.com", subject, keys.publicKey, keys.privateKey, "aes128gcm")).not.toThrow();
  }
});
