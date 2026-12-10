import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sendInviteEmail } from "../src/mail";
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

type Sent = { url: string; headers: Record<string, string>; body: { from: string; to: string; subject: string; html: string; text: string } };

/** Stands in for Resend: records each email, and answers with `status` after `delayMs`. */
function fakeResend() {
  const sent: Sent[] = [];
  const fake: { sent: Sent[]; status: number; delayMs: number; fetch: typeof fetch } = {
    sent,
    status: 200,
    delayMs: 0,
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      if (fake.delayMs) await new Promise((resolve) => setTimeout(resolve, fake.delayMs));
      sent.push({ url: String(url), headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
      return fake.status < 300
        ? Response.json({ id: `email-${sent.length}` }, { status: fake.status })
        : Response.json({ statusCode: fake.status, name: "application_error", message: "down" }, { status: fake.status });
    }) as typeof fetch,
  };
  return fake;
}

async function fixture(options: { mail?: boolean } = {}) {
  setNowOverride(Date.parse("2026-10-23T09:00:00+07:00"));
  const dataDir = mkdtempSync(join(tmpdir(), "toggle-mail-"));
  directories.push(dataDir);
  const familyKey = new URL(runSetup(dataDir).link).pathname.split("/").at(-1)!;
  const resend = fakeResend();
  const server = startServer({ dataDir, port: 0, test: true, mail: options.mail === false ? undefined : { apiKey: "re_test", fetch: resend.fetch } });
  servers.push(server);
  const alerts: { id: number; name: string; email: string; sent?: boolean }[] = [];
  server.pusher.sendInviteRequest = (id, name, email, sent) => void alerts.push({ id, name, email, ...(sent ? { sent } : {}) });
  const send = (method: string, path: string, body?: unknown, cookie?: string) => fetch(new URL(path, server.url), {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const join_ = async (name: string) => {
    const response = await send("POST", `/api/families/${familyKey}/members`, { name, color: "#F4C6D3", emoji: "🌸", language: "en" });
    expect(response.status).toBe(201);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  };
  const owner = await join_("Anh");
  const ask = async (name: string, email: string, extra: Record<string, string> = {}) => {
    expect((await send("POST", "/api/invite-requests", { name, email, ...extra })).status).toBe(202);
    await server.mailIdle();
  };
  const list = async () => (await (await send("GET", "/api/invite-requests", undefined, owner)).json()).requests as { id: number; name: string }[];
  const db = () => new Database(join(dataDir, "toggle.sqlite"));
  const codeIn = (mail: Sent) => mail.body.text.match(/\/start\/([\w-]+)/)![1]!;
  return { server, resend, alerts, send, join_, owner, ask, list, db, codeIn };
}

test("invite emails — the first request gets a working start link by email, and leaves the list", async () => {
  const f = await fixture();
  await f.ask("Lan", "lan@example.com");
  expect(f.resend.sent).toHaveLength(1);
  const [mail] = f.resend.sent;
  expect(mail!.url).toBe("https://api.resend.com/emails");
  expect(mail!.headers).toMatchObject({ Authorization: "Bearer re_test", "Content-Type": "application/json", "User-Agent": "doneyet" });
  expect(mail!.headers["Idempotency-Key"]).toBeTruthy();
  expect(mail!.body).toMatchObject({ from: "DoneYet <hello@mail.doneyet.me>", to: "lan@example.com" });
  expect(mail!.body.text).toContain("https://doneyet.me/start/");
  expect(mail!.body.html).toContain("https://doneyet.me/start/");
  expect((await f.send("GET", `/api/invites/${f.codeIn(mail!)}`)).status).toBe(200);
  expect(await f.list()).toEqual([]);
  const db = f.db();
  expect(db.query("SELECT sentAuto, sentAt IS NOT NULL AS sent FROM invite_request").all()).toEqual([{ sentAuto: 1, sent: 1 }]);
  db.close();
  expect(f.alerts).toEqual([{ id: 1, name: "Lan", email: "lan@example.com", sent: true }]);
});

test("invite emails — after 100 sent by themselves, a new request waits with the usual alert", async () => {
  const f = await fixture();
  const db = f.db();
  for (let i = 0; i < 100; i += 1) {
    db.run("INSERT INTO invite_request (name, email, createdAt, sentAt, sentAuto) VALUES ('P', ?, 1, 1, 1)", [`p${i}@example.com`]);
  }
  db.close();
  await f.ask("Lan", "lan@example.com");
  expect(f.resend.sent).toHaveLength(0);
  expect((await f.list()).map((request) => request.name)).toEqual(["Lan"]);
  expect(f.alerts).toEqual([{ id: 101, name: "Lan", email: "lan@example.com" }]);
});

test("invite emails — many requests at once never send more than 100 by themselves", async () => {
  const f = await fixture();
  const db = f.db();
  for (let i = 0; i < 98; i += 1) {
    db.run("INSERT INTO invite_request (name, email, createdAt, sentAt, sentAuto) VALUES ('P', ?, 1, 1, 1)", [`p${i}@example.com`]);
  }
  db.close();
  await Promise.all([1, 2, 3, 4].map((i) => f.send("POST", "/api/invite-requests", { name: `N${i}`, email: `n${i}@example.com` })));
  await f.server.mailIdle();
  expect(f.resend.sent).toHaveLength(2);
  expect(await f.list()).toHaveLength(2);
});

test("invite emails — a failed email leaves the request waiting, with the usual alert", async () => {
  const f = await fixture();
  f.resend.status = 500;
  await f.ask("Lan", "lan@example.com");
  expect(f.resend.sent).toHaveLength(1);
  expect((await f.list()).map((request) => request.name)).toEqual(["Lan"]);
  expect(f.alerts).toEqual([{ id: 1, name: "Lan", email: "lan@example.com" }]);
  // The failed try used no slot of the 100.
  const db = f.db();
  expect(db.query("SELECT COUNT(*) AS n FROM invite_request WHERE sentAuto = 1").get()).toEqual({ n: 0 });
  // The link nobody received is gone, so it can never be used.
  expect(db.query("SELECT COUNT(*) AS n FROM invite WHERE usedAt IS NULL").get()).toEqual({ n: 0 });
  db.close();
});

test("invite emails — a stop mid-email waits for it, so a failed email still leaves the request waiting", async () => {
  const f = await fixture();
  f.resend.status = 500;
  f.resend.delayMs = 100;
  expect((await f.send("POST", "/api/invite-requests", { name: "Lan", email: "lan@example.com" })).status).toBe(202);
  await f.server.stop(true);
  const db = f.db();
  expect(db.query("SELECT sentAt FROM invite_request WHERE email = 'lan@example.com'").get()).toEqual({ sentAt: null });
  db.close();
});

test("invite emails — an email with <, > or a comma is refused, so one request reaches one inbox", async () => {
  const f = await fixture();
  for (const email of ["a<b@c.de", "a@b.de>", "a@b.de,c@d.ef", "\"x\"@b.de"]) {
    expect((await f.send("POST", "/api/invite-requests", { name: "Lan", email })).status).toBe(422);
  }
  expect(f.resend.sent).toHaveLength(0);
});

test("invite emails — a network error counts as a failed email", async () => {
  const f = await fixture();
  f.resend.fetch = (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch;
  const result = await sendInviteEmail({ apiKey: "k", from: "a@b.c", to: "lan@example.com", name: "Lan", link: "https://doneyet.me/start/x", idempotencyKey: "x", fetch: f.resend.fetch });
  expect(result).toBe(false);
});

test("invite emails — the bot trap and a repeat email send nothing", async () => {
  const f = await fixture();
  await f.ask("Bot", "bot@example.com", { website: "x" });
  expect(f.resend.sent).toHaveLength(0);
  await f.ask("Lan", "lan@example.com");
  await f.ask("Lan", "LAN@example.com");
  expect(f.resend.sent).toHaveLength(1);
  expect(f.alerts).toHaveLength(1);
});

test("invite emails — with no mail key, requests wait as before and nothing is sent", async () => {
  const f = await fixture({ mail: false });
  await f.ask("Lan", "lan@example.com");
  expect(f.resend.sent).toHaveLength(0);
  expect((await f.list()).map((request) => request.name)).toEqual(["Lan"]);
  expect(f.alerts).toEqual([{ id: 1, name: "Lan", email: "lan@example.com" }]);
  expect((await f.send("POST", "/api/invite-requests/1/send", undefined, f.owner)).status).toBe(503);
  expect(await f.list()).toHaveLength(1);
});

test("invite emails — Send link emails a waiting request, and only the owner may use it", async () => {
  const f = await fixture();
  f.resend.status = 500;
  await f.ask("Lan", "lan@example.com");
  expect(f.resend.sent).toHaveLength(1);

  const other = await f.join_("Bình");
  expect((await f.send("POST", "/api/invite-requests/1/send", undefined, other)).status).toBe(403);
  expect((await f.send("POST", "/api/invite-requests/1/send")).status).toBe(401);
  expect(f.resend.sent).toHaveLength(1);

  // Still failing: 502, and the request keeps waiting.
  expect((await f.send("POST", "/api/invite-requests/1/send", undefined, f.owner)).status).toBe(502);
  expect(await f.list()).toHaveLength(1);

  f.resend.status = 200;
  expect((await f.send("POST", "/api/invite-requests/1/send", undefined, f.owner)).status).toBe(204);
  expect(f.resend.sent).toHaveLength(3);
  expect((await f.send("GET", `/api/invites/${f.codeIn(f.resend.sent[2]!)}`)).status).toBe(200);
  expect(await f.list()).toEqual([]);
  const db = f.db();
  expect(db.query("SELECT sentAuto, sentAt IS NOT NULL AS sent FROM invite_request").all()).toEqual([{ sentAuto: 0, sent: 1 }]);
  db.close();

  // Sent already, or never there.
  expect((await f.send("POST", "/api/invite-requests/1/send", undefined, f.owner)).status).toBe(404);
  expect((await f.send("POST", "/api/invite-requests/99/send", undefined, f.owner)).status).toBe(404);
  expect(f.resend.sent).toHaveLength(3);
  // The owner sent it: no alert about it.
  expect(f.alerts).toHaveLength(1);
});

test("invite emails — the email is short, English then Vietnamese, and safe for any name", async () => {
  const resend = fakeResend();
  expect(await sendInviteEmail({
    apiKey: "k", from: "DoneYet <hello@mail.doneyet.me>", to: "lan@example.com", name: "<b>Lan</b>",
    link: "https://doneyet.me/start/abc", idempotencyKey: "invite-abc", fetch: resend.fetch,
  })).toBe(true);
  const { body, headers } = resend.sent[0]!;
  expect(headers["Idempotency-Key"]).toBe("invite-abc");
  expect(body.subject).toContain("Your DoneYet family link");
  for (const part of [body.text, body.html]) {
    expect(part).toContain("https://doneyet.me/start/abc");
    expect(part).toContain("Here is your link to start your family on DoneYet");
    expect(part).toContain("Open it on your phone");
    expect(part).toContain("The link works once");
    expect(part).toContain("Link chỉ dùng được một lần");
    expect(part.indexOf("Open it on your phone")).toBeLessThan(part.indexOf("Link chỉ dùng được một lần"));
  }
  expect(body.html).not.toContain("<b>Lan</b>");
  expect(body.html).toContain("&lt;b&gt;Lan&lt;/b&gt;");
});

test("invite emails — the owner's list carries the numbers: sent by themselves, by hand, waiting, and the 100 limit", async () => {
  const f = await fixture();
  const db = f.db();
  for (let i = 0; i < 3; i += 1) {
    db.run("INSERT INTO invite_request (name, email, createdAt, sentAt, sentAuto) VALUES ('P', ?, 1, 1, 1)", [`p${i}@example.com`]);
  }
  db.run("INSERT INTO invite_request (name, email, createdAt, sentAt, sentAuto) VALUES ('H', 'h@example.com', 1, 1, 0)");
  db.run("INSERT INTO invite_request (name, email, createdAt) VALUES ('W', 'w@example.com', 1)");
  db.close();
  const reply = await (await f.send("GET", "/api/invite-requests", undefined, f.owner)).json();
  expect(reply.sentAuto).toBe(3);
  expect(reply.sentByHand).toBe(1);
  expect(reply.limit).toBe(100);
  expect(reply.requests.map((request: { name: string }) => request.name)).toEqual(["W"]);

  const other = await f.join_("Bình");
  expect((await f.send("GET", "/api/invite-requests", undefined, other)).status).toBe(403);
});
