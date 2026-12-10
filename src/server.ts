import type { BunRequest, Server } from "bun";
import { randomBytes } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";

import { startBackups } from "./backup";
import {
  canInviteFamily,
  countAutoSent,
  countSentByHand,
  deleteInviteRequest,
  getWaitingInviteRequest,
  insertInviteRequest,
  inviterId,
  listInviteRequests,
  markInviteRequestSent,
  unmarkInviteRequestSent,
  deleteUnusedInvite,
  canManageChore,
  canSeeChore,
  deleteChore,
  deleteDevice,
  getDeviceByKey,
  getFamily,
  getFamilyByKey,
  getInvite,
  getMark,
  getMember,
  getSlot,
  deleteMark,
  inFamily,
  insertChore,
  insertDevice,
  insertInvite,
  insertMark,
  insertMember,
  listMembers,
  listTodayChores,
  openDb,
  overdueDate,
  leaveIfNoPhone,
  rejoinMember,
  removeMember,
  resetFamilyKey,
  setDevicePush,
  setChoreMuted,
  setRole,
  skipTurn,
  startFamily,
  unskipTurn,
  updateChore,
  updateMember,
  type CallerDevice,
  type Family,
  type Member,
} from "./db";
import { createEventHub } from "./events";
import { DEFAULT_MAIL_FROM, sendInviteEmail } from "./mail";
import { historyPage } from "./history";
import { checkChoreFields } from "./chore-fields";
import { checkMemberFields, cleanName } from "./names";
import {
  builtAssetResponse,
  fontResponse,
  iconResponse,
  landingFileResponse,
  landingResponse,
  manifestResponse,
  pageResponse,
  serviceWorkerResponse,
} from "./pages";
import { createPusher, type MarkEvent, type Pusher } from "./push";
import { createReminders } from "./reminders";
import { DEFAULT_PORT, PUBLIC_URL, startLink, type Role } from "./shared/constants";
import { t } from "./shared/i18n";
import { isValidDate, knownTimeZone, localDate, now, serverTimeZone, setNowOverride } from "./time";

type StartOptions = {
  dataDir: string;
  port: number;
  test?: boolean;
  pingMs?: number;
  push?: { retryDelayMs?: number; timeoutMs?: number };
  onChange?: (event: MarkEvent) => void | Promise<void>;
  /** The old address; a phone with no key here fetches its key from there once. */
  moveFrom?: string;
  /** Anyone may start a family at /start; off, only a new-family link does. */
  openSignup?: boolean;
  /** Cloudflare Web Analytics site token: the landing page alone loads the beacon. */
  analyticsToken?: string;
  /** The header a trusted proxy puts the visitor's address in, like `cf-connecting-ip`; unset, the connection's own address. */
  visitorHeader?: string;
  /** With no key, no email goes out: invite requests wait for the owner. */
  mail?: { apiKey: string; from?: string; fetch?: typeof fetch };
};
type AppServer = Server & {
  pusher: Pusher;
  reminders: ReturnType<typeof createReminders>;
  /** Settles once every invite email started so far has finished. */
  mailIdle(): Promise<void>;
};
type JsonRecord = Record<string, unknown>;
type Joined = { deviceKey: string; oldDeviceKey: string | null; oldFamilyId: number | null };

const DEVICE_COOKIE = "toggle_device";
const COOKIE_MAX_AGE = 34_560_000;
const MOVED_COOKIE = "toggle_moved";
const MOVE_CODE_MS = 120_000;
/** The first requests answered by email without the owner; later ones wait for Send link. */
const AUTO_SEND_LIMIT = 100;
/** New families one visitor address may start an hour, with open sign-up. */
const SIGNUPS_PER_HOUR = 5;
/** New families all visitors together may start an hour, with open sign-up. */
const SIGNUPS_PER_HOUR_ALL = 60;
const HOUR_MS = 3_600_000;

function apiError(status: number, code: string, field: string | null): Response {
  return Response.json({ error: { code, field } }, { status });
}

function methodNotAllowed(): Response {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "GET, HEAD" },
  });
}

function isPageMethod(request: Request): boolean {
  return request.method === "GET" || request.method === "HEAD";
}

function memberJson(member: Member) {
  return {
    id: member.id,
    name: member.name,
    color: member.color,
    emoji: member.emoji,
    language: member.language,
  };
}

function publicMemberJson(member: Member) {
  const { language: _language, ...publicMember } = memberJson(member);
  return publicMember;
}

function todayMemberJson(db: import("bun:sqlite").Database, member: Member) {
  return {
    id: member.id,
    name: member.name,
    color: member.color,
    emoji: member.emoji,
    role: member.role,
    removed: member.removedAt !== null,
    alertsOff: db.query(
      "SELECT 1 FROM device WHERE memberId = ? AND pushEndpoint IS NOT NULL LIMIT 1",
    ).get(member.id) === null,
  };
}

function setDeviceCookie(headers: Headers, deviceKey: string): void {
  headers.set(
    "Set-Cookie",
    `${DEVICE_COOKIE}=${deviceKey}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}`,
  );
}

function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get("cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}

async function jsonBody(request: Request): Promise<JsonRecord> {
  try {
    const value = await request.json();
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as JsonRecord
      : {};
  } catch {
    return {};
  }
}

function newDeviceKey(): string {
  return randomBytes(32).toString("base64url");
}

function pushSubscription(
  body: JsonRecord,
  testMode: boolean,
): { endpoint: string; p256dh: string; auth: string } | null {
  const keys = body.keys;
  if (
    typeof body.endpoint !== "string"
    || keys === null
    || typeof keys !== "object"
    || Array.isArray(keys)
  ) return null;
  const { p256dh, auth } = keys as JsonRecord;
  if (
    typeof p256dh !== "string"
    || p256dh.length === 0
    || typeof auth !== "string"
    || auth.length === 0
  ) return null;
  try {
    const endpoint = new URL(body.endpoint);
    const secure = endpoint.protocol === "https:";
    const testLoopback = testMode
      && endpoint.protocol === "http:"
      && endpoint.hostname === "127.0.0.1";
    if (!secure && !testLoopback) return null;
  } catch {
    return null;
  }
  return { endpoint: body.endpoint, p256dh, auth };
}

export function startServer(opts: StartOptions): AppServer {
  const db = openDb(opts.dataDir);
  const eventHub = createEventHub({ pingMs: opts.pingMs });
  const pusher = createPusher({ db, ...opts.push });
  const reminders = createReminders(db, pusher);
  let backups: ReturnType<typeof startBackups> | undefined;
  let lastNoFamilyLogAt = Number.NEGATIVE_INFINITY;
  const mail = opts.mail?.apiKey ? opts.mail : null;
  let mailing = Promise.resolve();

  /**
   * Makes a new-family link as the first family's owner, and emails it; never throws.
   * The caller marks the request sent first; on false it waits again, and the unsent link is gone.
   */
  async function emailInviteLink(id: number, request: { name: string; email: string }): Promise<boolean> {
    const ownerId = inviterId(db);
    const code = randomBytes(32).toString("base64url");
    let sent = false;
    try {
      sent = mail !== null && ownerId !== null && insertInvite(db, code, ownerId, now()) && await sendInviteEmail({
        apiKey: mail.apiKey,
        from: mail.from ?? DEFAULT_MAIL_FROM,
        to: request.email,
        name: request.name,
        link: startLink(code),
        idempotencyKey: `invite-${code}`,
        fetch: mail.fetch,
      });
    } catch (error) {
      console.error("invite email failed", error);
    }
    if (!sent) {
      try {
        deleteUnusedInvite(db, code);
        unmarkInviteRequestSent(db, id);
      } catch (error) {
        console.error("invite request not put back", error);
      }
    }
    return sent;
  }

  /** Emails one of the first 100 new requests its link after the reply; otherwise the owner hears it waits. */
  function answerInviteRequest(id: number, name: string, email: string): void {
    // Claimed in one transaction, so requests at once never pass 100.
    const claimed = mail !== null && inviterId(db) !== null
      && db.transaction(() => countAutoSent(db) < AUTO_SEND_LIMIT && markInviteRequestSent(db, id, now(), true)).immediate();
    if (!claimed) {
      pusher.sendInviteRequest(id, name, email);
      return;
    }
    const task = emailInviteLink(id, { name, email })
      .then((sent) => pusher.sendInviteRequest(id, name, email, sent))
      .catch((error) => console.error("invite alert failed", error));
    mailing = Promise.all([mailing, task]).then(() => {});
  }

  function logAfterChangeError(error: unknown): void {
    console.error("afterChange failed", error);
  }

  /** Refreshes the family's screens, or only `memberId`'s, after the write commits, and sends the event's alerts. */
  function afterCommit(familyId: number, event?: MarkEvent, memberId?: number): void {
    setTimeout(() => {
      eventHub.emit(familyId, memberId);
      if (event) pusher.send(event);
      if (!event || !opts.onChange) return;
      try {
        const result = opts.onChange(event);
        Promise.resolve(result).catch(logAfterChangeError);
      } catch (error) {
        logAfterChangeError(error);
      }
    }, 0);
  }

  function logMissingFamily(): void {
    const timestamp = Date.now();
    if (timestamp - lastNoFamilyLogAt < 60_000) return;
    console.warn("Run bun run setup first");
    lastNoFamilyLogAt = timestamp;
  }

  function familyForKey(familyKey: string) {
    if (!getFamily(db, 1)) logMissingFamily();
    return getFamilyByKey(db, familyKey);
  }

  function currentDevice(request: Request): CallerDevice | null {
    const key = cookieValue(request, DEVICE_COOKIE);
    return key === null ? null : getDeviceByKey(db, key);
  }

  /** The caller's device, or the error reply when it is not a manager's. */
  function managerDevice(request: Request): CallerDevice | Response {
    const device = currentDevice(request);
    if (!device) return apiError(401, "NO_ACCESS", null);
    if (getMember(db, device.memberId)?.role !== "manager") return apiError(403, "NOT_MANAGER", null);
    return device;
  }

  /** A private chore's owner, whose phones alone hear its changes; undefined for a shared chore. */
  const privateOwner = (choreId: number) => db.query<{ createdBy: number }, [number]>(
    "SELECT createdBy FROM chore WHERE id = ? AND private = 1",
  ).get(choreId)?.createdBy;

  function choreReply(choreId: number, today: string, status: number, device: CallerDevice, toAll = false): Response {
    const chore = listTodayChores(db, today, device.memberId).find(({ id }) => id === choreId);
    afterCommit(device.familyId, undefined, toAll ? undefined : privateOwner(choreId));
    return Response.json({ chore }, { status });
  }

  /**
   * Swaps this phone's device for a new one of `member`, inside the caller's transaction:
   * a phone belongs to one family, so joining another leaves the old one.
   */
  function replaceDevice(request: Request, memberId: number): Joined {
    const oldKey = cookieValue(request, DEVICE_COOKIE);
    const old = oldKey === null ? null : getDeviceByKey(db, oldKey);
    if (oldKey !== null) deleteDevice(db, oldKey);
    const deviceKey = newDeviceKey();
    insertDevice(db, { memberId, deviceKey, createdAt: now() });
    if (old && old.familyId !== getMember(db, memberId)!.familyId) leaveIfNoPhone(db, old.memberId, now());
    return { deviceKey, oldDeviceKey: old?.deviceKey ?? null, oldFamilyId: old?.familyId ?? null };
  }

  function joinedReply(member: Member, joined: Joined, extra: object = {}): Response {
    const headers = new Headers({ "Content-Type": "application/json" });
    setDeviceCookie(headers, joined.deviceKey);
    if (joined.oldDeviceKey !== null) eventHub.closeDevice(joined.oldDeviceKey);
    afterCommit(member.familyId);
    if (joined.oldFamilyId !== null && joined.oldFamilyId !== member.familyId) afterCommit(joined.oldFamilyId);
    return new Response(JSON.stringify({ member: memberJson(member), ...extra }), {
      status: 201,
      headers,
    });
  }

  const openSignup = opts.openSignup === true;
  // shortcut: counted in memory per process, so a restart clears it; fine for one server, move to the database if it ever runs on several.
  const signups = new Map<string, number[]>();
  // Same shortcut: the site-wide count and the last alert time live in memory too.
  let allSignups: number[] = [];
  let lastBusyAlertAt = Number.NEGATIVE_INFINITY;

  /**
   * One visitor: the named proxy header, else the connection's own address.
   * Only one header counts, so a visitor can't pick a new address by sending its own headers through a proxy that passes them on.
   */
  // shortcut: a visitor who reaches the server directly, past the proxy, can still send that header; fine for a family tool, block direct access if abuse shows up.
  function visitorAddress(request: Request, connection: string | undefined): string {
    const named = opts.visitorHeader ? request.headers.get(opts.visitorHeader)?.split(",")[0]?.trim() : undefined;
    return named || connection || "unknown";
  }

  /**
   * Starts a family from a new-family link (`code`) or, with a `visitor`, from open sign-up.
   * Body checks are the same for both; the limit check and the write run with no await between them.
   */
  async function startFromBody(request: Request, code: string | null, visitor?: string): Promise<Response> {
    const body = await jsonBody(request);
    const familyName = typeof body.familyName === "string" ? cleanName(body.familyName) : "";
    if (familyName.length === 0) return apiError(422, "FAMILY_NAME_EMPTY", "familyName");
    if ([...familyName].length > 40) return apiError(422, "FAMILY_NAME_TOO_LONG", "familyName");
    const checked = checkMemberFields(body, { partial: false });
    if (!checked.ok) return apiError(422, checked.code, checked.field);
    const value = checked.value as Required<typeof checked.value>;
    const timestamp = now();
    const recent = visitor === undefined ? [] : (signups.get(visitor) ?? []).filter((at) => at > timestamp - HOUR_MS);
    if (visitor !== undefined) {
      if (recent.length >= SIGNUPS_PER_HOUR) return apiError(429, "TOO_MANY", null);
      allSignups = allSignups.filter((at) => at > timestamp - HOUR_MS);
      if (allSignups.length >= SIGNUPS_PER_HOUR_ALL) {
        if (lastBusyAlertAt <= timestamp - HOUR_MS) {
          lastBusyAlertAt = timestamp;
          pusher.sendSignupsPaused(allSignups.length);
        }
        return apiError(429, "BUSY", null);
      }
      for (const [address, times] of signups) if (times.every((at) => at <= timestamp - HOUR_MS)) signups.delete(address);
    }
    const result = db.transaction(() => {
      const started = startFamily(db, {
        code,
        familyKey: randomBytes(32).toString("base64url"),
        name: familyName,
        // The starting phone's zone; a missing or unknown one falls back to the server's.
        // shortcut: zone fixed at start, add a settings choice if families move.
        timeZone: knownTimeZone(body.timeZone) ?? serverTimeZone(),
        member: { ...value, createdAt: timestamp },
        sample: { name: t(value.language, "sample.waterPlants"), emoji: "🪴" },
      });
      return started.ok ? { ...started, joined: replaceDevice(request, started.member.id) } : started;
    }).immediate();
    if (!result.ok) return apiError(result.code === "LINK_INVALID" ? 404 : 409, result.code, "code");
    if (visitor !== undefined) {
      signups.set(visitor, [...recent, timestamp]);
      allSignups.push(timestamp);
    }
    pusher.sendNewFamily(familyName, result.member.id);
    return joinedReply(result.member, result.joined, { familyKey: result.family.familyKey });
  }

  /** Picks or adds the member and adds this device, in one transaction that re-checks the key. */
  function joinMember(request: Request, familyKey: string, pick: (family: Family) => Member | Response): Response {
    const result = inFamily(db, familyKey, (family) => {
      const picked = pick(family);
      return picked instanceof Response ? picked : { member: picked, joined: replaceDevice(request, picked.id) };
    });
    if (result === null) return apiError(404, "LINK_INVALID", "familyKey");
    if (result instanceof Response) return result;
    return joinedReply(result.member, result.joined);
  }

  // shortcut: codes live in memory, so a deploy mid-move costs one failed try; fine for one process.
  const moveCodes = new Map<string, { deviceKey: string; expiresAt: number }>();
  // Parsed once, so a trailing slash still works and a bad value stops the start.
  const moveFrom = opts.moveFrom ? new URL(opts.moveFrom).origin : null;

  function redirect(location: string, headers = new Headers()): Response {
    headers.set("Location", location);
    return new Response(null, { status: 302, headers });
  }

  /** On the old address: hands this phone's key to the new address through a one-time code. */
  function moveOut(request: Request): Response {
    const device = currentDevice(request);
    const from = new URL(request.url).searchParams.get("from") === "landing" ? "?from=landing" : "";
    if (device === null) return redirect(`${PUBLIC_URL}/move/none${from}`);
    const timestamp = now();
    for (const [code, entry] of moveCodes) if (entry.expiresAt < timestamp) moveCodes.delete(code);
    const code = randomBytes(24).toString("base64url");
    moveCodes.set(code, { deviceKey: device.deviceKey, expiresAt: timestamp + MOVE_CODE_MS });
    return redirect(`${PUBLIC_URL}/move/${code}${from}`);
  }

  /**
   * On the new address: saves the handed-over key, unless the phone is already signed in here.
   * No old key means never retry; a failed code may retry after 10 minutes.
   */
  function moveIn(request: Request, code: string): Response {
    const entry = moveCodes.get(code);
    moveCodes.delete(code);
    const moved = entry !== undefined && entry.expiresAt >= now();
    const headers = new Headers();
    if (moved && currentDevice(request) === null) setDeviceCookie(headers, entry.deviceKey);
    const triedFor = code === "none" ? 31_536_000 : moved ? COOKIE_MAX_AGE : 600;
    headers.append("Set-Cookie", `${MOVED_COOKIE}=1; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${triedFor}`);
    // A visitor with no key goes back to the landing page it came from; a moved key opens the app.
    const back = !moved && new URL(request.url).searchParams.get("from") === "landing" ? "/" : "/app";
    // The mark stops a loop in a browser that drops cookies.
    return redirect(`${back}?moved=1`, headers);
  }

  /** True when a phone with no key here should first fetch its key from the old address. */
  function shouldMove(request: Request): boolean {
    const url = new URL(request.url);
    return moveFrom !== null && currentDevice(request) === null && cookieValue(request, MOVED_COOKIE) === null
      && !url.searchParams.has("moved") && url.host !== new URL(moveFrom).host;
  }

  /** Visitors see the landing page; a joined phone (or an icon installed before /app) goes to the app, unless it asks for the landing page. */
  function rootPage(request: Request): Response {
    if (new URL(request.url).searchParams.has("landing")) return landingResponse(200, openSignup, undefined, opts.analyticsToken);
    if (shouldMove(request)) return redirect(`${moveFrom}/move?from=landing`);
    return currentDevice(request) === null ? landingResponse(200, openSignup, undefined, opts.analyticsToken) : redirect("/app");
  }

  function appPage(request: Request): Response {
    const device = currentDevice(request);
    if (shouldMove(request)) return redirect(`${moveFrom}/move`);
    const family = device === null ? null : getFamily(db, device.familyId);
    const href = family === null
      ? "/manifest.webmanifest"
      : `/families/${encodeURIComponent(family.familyKey)}/manifest.webmanifest`;
    return pageResponse(href);
  }

  function joinPage(familyKey: string): Response {
    return pageResponse(`/families/${encodeURIComponent(familyKey)}/manifest.webmanifest`);
  }

  if (!getFamily(db, 1)) logMissingFamily();

  /**
   * Test mode only: a clock set to an earlier day starts that day fresh, instead
   * of every tick stopping at CLOCK_BEHIND because the start tick used the real date.
   */
  function rewindTestDay(nowMs: number): void {
    db.transaction(() => {
      for (const family of db.query<Family, []>("SELECT * FROM family").all()) {
        const today = localDate(nowMs, family.timeZone);
        if (family.recordedThrough === null || today >= family.recordedThrough) continue;
        db.query("UPDATE family SET recordedThrough = ? WHERE id = ?").run(localDate(nowMs - 86_400_000, family.timeZone), family.id);
        db.query(`
          DELETE FROM slotDay WHERE date >= ? AND slotId IN (SELECT slot.id FROM slot JOIN chore ON chore.id = slot.choreId WHERE chore.familyId = ?)
        `).run(today, family.id);
      }
    }).immediate();
  }

  let server: Server;
  try {
    server = Bun.serve({
      port: opts.port,
      routes: {
        "/": (request) => isPageMethod(request) ? rootPage(request) : methodNotAllowed(),
        "/app": (request) => isPageMethod(request) ? appPage(request) : methodNotAllowed(),
        "/join/:familyKey": (
          request: BunRequest<"/join/:familyKey">,
        ) => isPageMethod(request) ? joinPage(request.params.familyKey) : methodNotAllowed(),
        "/start": (request) => isPageMethod(request) ? pageResponse("/manifest.webmanifest") : methodNotAllowed(),
        "/start/:code": (request) => isPageMethod(request) ? pageResponse("/manifest.webmanifest") : methodNotAllowed(),
        ...(moveFrom ? {
          "/move": (request: Request) => isPageMethod(request) ? moveOut(request) : methodNotAllowed(),
          // GET only: a HEAD from a link previewer must not use up the code.
          "/move/:code": (request: BunRequest<"/move/:code">) => request.method === "GET"
            ? moveIn(request, request.params.code)
            : methodNotAllowed(),
        } : {}),
        "/manifest.webmanifest": (request) => isPageMethod(request)
          ? manifestResponse()
          : methodNotAllowed(),
        "/families/:familyKey/manifest.webmanifest": (
          request: BunRequest<"/families/:familyKey/manifest.webmanifest">,
        ) => isPageMethod(request)
          ? manifestResponse(request.params.familyKey)
          : methodNotAllowed(),
        "/sw.js": (request) => isPageMethod(request)
          ? serviceWorkerResponse()
          : methodNotAllowed(),
        "/privacy": (request) => isPageMethod(request)
          ? landingFileResponse("/landing/privacy.html")
          : methodNotAllowed(),
        "/landing/*": (request) => isPageMethod(request)
          ? landingFileResponse(new URL(request.url).pathname)
          : methodNotAllowed(),
        "/icons/*": (request) => isPageMethod(request)
          ? iconResponse(new URL(request.url).pathname)
          : methodNotAllowed(),
        "/fonts/*": (request) => isPageMethod(request)
          ? fontResponse(new URL(request.url).pathname)
          : methodNotAllowed(),
        "/api/families/:familyKey/members": async (
          request: BunRequest<"/api/families/:familyKey/members">,
        ) => {
          const family = familyForKey(request.params.familyKey);
          if (!family) return apiError(404, "LINK_INVALID", "familyKey");

          if (request.method === "GET") {
            return Response.json({ familyName: family.name, members: listMembers(db, family.id).map(publicMemberJson) });
          }
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);

          const checked = checkMemberFields(await jsonBody(request), { partial: false });
          if (!checked.ok) return apiError(422, checked.code, checked.field);
          const value = checked.value as Required<typeof checked.value>;
          return joinMember(request, request.params.familyKey, (joined) => {
            const inserted = insertMember(db, { ...value, familyId: joined.id, createdAt: now() });
            return inserted.ok ? inserted.member : apiError(409, "NAME_TAKEN", "name");
          });
        },
        "/api/families/:familyKey/devices": async (
          request: BunRequest<"/api/families/:familyKey/devices">,
        ) => {
          if (!familyForKey(request.params.familyKey)) {
            return apiError(404, "LINK_INVALID", "familyKey");
          }
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          const body = await jsonBody(request);
          return joinMember(request, request.params.familyKey, (family) => {
            // A removed member picked from the list comes back, only into their own family.
            const member = Number.isInteger(body.memberId)
              ? rejoinMember(db, family.id, body.memberId as number)
              : null;
            return member ?? apiError(404, "MEMBER_NOT_FOUND", "memberId");
          });
        },
        "/api/today": (request) => {
          if (request.method !== "GET") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const family = getFamily(db, device.familyId);
          const member = getMember(db, device.memberId);
          if (!family || !member) return apiError(401, "NO_ACCESS", null);

          const currentNow = now();
          const date = localDate(currentNow, device.timeZone);
          const body = {
            now: currentNow,
            date,
            me: {
              memberId: member.id,
              language: member.language,
              alertsOn: device.pushEndpoint !== null,
              role: member.role,
              canInviteFamily: canInviteFamily(db, member.id),
            },
            familyName: family.name,
            familyKey: family.familyKey,
            timeZone: family.timeZone,
            ownerMemberId: family.ownerMemberId,
            members: listMembers(db, family.id).map((listed) => todayMemberJson(db, listed)),
            chores: listTodayChores(db, date, member.id),
          };
          const headers = new Headers({ "Content-Type": "application/json" });
          setDeviceCookie(headers, device.deviceKey);
          return new Response(JSON.stringify(body), { headers });
        },
        "/api/history": (request) => {
          if (request.method !== "GET") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const family = getFamily(db, device.familyId);
          if (!family) return apiError(401, "NO_ACCESS", null);
          const params = new URL(request.url).searchParams;
          const before = params.get("before");
          const today = localDate(now(), device.timeZone);
          if (before !== null && (!isValidDate(before) || before > today)) {
            return apiError(422, "DATE_INVALID", "before");
          }
          const rawChoreId = params.get("choreId");
          let choreId: number | null = null;
          if (rawChoreId !== null) {
            choreId = /^\d+$/.test(rawChoreId) ? Number(rawChoreId) : NaN;
            if (!Number.isSafeInteger(choreId) || !canSeeChore(db, device.memberId, choreId)) {
              return apiError(404, "CHORE_NOT_FOUND", "choreId");
            }
          }
          return Response.json(historyPage(db, family, before, choreId, device.memberId));
        },
        "/api/push-key": (request) => {
          if (request.method !== "GET") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const family = getFamily(db, device.familyId);
          if (!family) return apiError(401, "NO_ACCESS", null);
          return Response.json({ vapidPublicKey: family.vapidPublicKey });
        },
        "/api/devices/current/push-subscription": async (request) => {
          if (request.method !== "PUT") return apiError(404, "NOT_FOUND", null);
          const body = await jsonBody(request);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const subscription = pushSubscription(body, opts.test === true);
          if (!subscription) return apiError(422, "SUBSCRIPTION_INVALID", "endpoint");
          setDevicePush(db, device.id, subscription);
          return new Response(null, { status: 204 });
        },
        "/api/members/current/muted-chores/:choreId": (
          request: BunRequest<"/api/members/current/muted-chores/:choreId">,
        ) => {
          if (request.method !== "PUT" && request.method !== "DELETE") {
            return apiError(404, "NOT_FOUND", null);
          }
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const rawChoreId = request.params.choreId;
          if (!/^\d+$/.test(rawChoreId)) return apiError(404, "CHORE_NOT_FOUND", "choreId");
          const choreId = Number(rawChoreId);
          if (!Number.isSafeInteger(choreId)
            || !setChoreMuted(db, device.memberId, choreId, request.method === "PUT")) {
            return apiError(404, "CHORE_NOT_FOUND", "choreId");
          }
          // A mute changes only this member's view.
          afterCommit(device.familyId, undefined, device.memberId);
          return new Response(null, { status: 204 });
        },
        "/api/marks/:date/:slotId": (
          request: BunRequest<"/api/marks/:date/:slotId">,
        ) => {
          if (request.method !== "PUT" && request.method !== "DELETE") {
            return apiError(404, "NOT_FOUND", null);
          }
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);

          const { date, slotId: rawSlotId } = request.params;
          if (!/^\d+$/.test(rawSlotId)) return apiError(404, "SLOT_NOT_FOUND", "slotId");
          const slotId = Number(rawSlotId);
          const slot = getSlot(db, slotId);
          // Someone else's private slot answers exactly as a missing one.
          const seen = slot !== null && canSeeChore(db, device.memberId, slot.choreId);
          const currentNow = now();
          const today = localDate(currentNow, device.timeZone);
          if (!isValidDate(date) || (date !== today && (!seen || date !== overdueDate(db, slotId, today)))) {
            return apiError(409, "DAY_OVER", "date");
          }
          if (request.method === "DELETE" && date !== today) {
            const existing = getMark(db, date, slotId);
            if (existing && localDate(existing.markedAt, device.timeZone) !== today) return apiError(409, "DAY_OVER", "date");
          }

          if (request.method === "PUT") {
            const result = insertMark(db, {
              date,
              slotId,
              memberId: device.memberId,
              markedAt: currentNow,
            });
            if (!result.ok) {
              if ("code" in result) {
                return apiError(result.code === "SLOT_NOT_FOUND" ? 404 : 409, result.code, "slotId");
              }
              const { memberId, markedAt } = result.existing;
              const mark = { memberId, markedAt };
              if (memberId === device.memberId) {
                return Response.json({ mark });
              }
              return Response.json(
                { error: { code: "ALREADY_MARKED", field: "slotId" }, mark },
                { status: 409 },
              );
            }

            const { memberId, markedAt } = result.mark;
            const { choreId, choreName, choreEmoji, slotTime } = result;
            afterCommit(device.familyId, { kind: "done", date, slotId, choreId, memberId, markedAt, choreName, choreEmoji, slotTime }, privateOwner(choreId));
            return Response.json({
              mark: { memberId, markedAt },
            }, { status: 201 });
          }

          if (!seen) return apiError(404, "SLOT_NOT_FOUND", "slotId");
          const deleted = deleteMark(db, date, slotId, device.memberId);
          if (deleted) {
            const { memberId, markedAt, choreId, choreName, choreEmoji, slotTime } = deleted;
            afterCommit(device.familyId, { kind: "undone", date, slotId, choreId, memberId, markedAt, choreName, choreEmoji, slotTime }, privateOwner(choreId));
            return new Response(null, { status: 204 });
          }

          const existing = getMark(db, date, slotId);
          if (!existing) return new Response(null, { status: 204 });
          const { memberId, markedAt } = existing;
          return Response.json(
            {
              error: { code: "NOT_YOUR_MARK", field: "slotId" },
              mark: { memberId, markedAt },
            },
            { status: 403 },
          );
        },
        "/api/members/:memberId": async (
          request: BunRequest<"/api/members/:memberId">,
        ) => {
          if (request.method !== "PATCH" && request.method !== "DELETE") return apiError(404, "NOT_FOUND", null);
          // Read the body before the device: a member removed while it uploads gets 401.
          const body = request.method === "PATCH" ? await jsonBody(request) : {};
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);

          const rawId = request.params.memberId;
          const memberId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;

          if (request.method === "DELETE") {
            if (!Number.isSafeInteger(memberId)) {
              const manager = managerDevice(request);
              return manager instanceof Response ? manager : apiError(404, "MEMBER_NOT_FOUND", "memberId");
            }
            const removed = removeMember(db, device.memberId, memberId, now());
            if (!removed.ok) {
              if (removed.code === "NOT_MANAGER") return apiError(403, removed.code, null);
              return apiError(removed.code === "MEMBER_NOT_FOUND" ? 404 : 409, removed.code, "memberId");
            }
            eventHub.closeMember(memberId);
            afterCommit(device.familyId);
            return new Response(null, { status: 204 });
          }

          const member = Number.isInteger(memberId) ? getMember(db, memberId) : null;
          if (!member || member.removedAt !== null || member.familyId !== device.familyId) {
            return apiError(404, "MEMBER_NOT_FOUND", "memberId");
          }
          const selfFields = ["name", "color", "emoji", "language"].some((field) => Object.hasOwn(body, field));
          if (selfFields && member.id !== device.memberId) return apiError(403, "NOT_YOU", "memberId");
          const hasRole = Object.hasOwn(body, "role");
          if (hasRole && body.role !== "manager" && body.role !== "member") {
            return apiError(422, "ROLE_INVALID", "role");
          }

          const checked = checkMemberFields(body, { partial: true });
          if (!checked.ok) return apiError(422, checked.code, checked.field);
          if (!hasRole && Object.keys(checked.value).length === 0) {
            return apiError(422, "NOTHING_TO_CHANGE", null);
          }

          // Role and self fields commit together: a taken name rolls the role back.
          const nameTaken = new Error("NAME_TAKEN");
          let result: ReturnType<typeof setRole>;
          try {
            result = db.transaction(() => {
              let changed = false;
              if (hasRole) {
                const roleResult = setRole(db, device.memberId, member.id, body.role as Role);
                if (!roleResult.ok) return roleResult;
                changed = roleResult.changed;
              }
              const updated = updateMember(db, member.id, checked.value);
              if (!updated.ok) throw nameTaken;
              return { ok: true as const, member: updated.member, changed };
            }).immediate();
          } catch (error) {
            if (error !== nameTaken) throw error;
            return apiError(409, "NAME_TAKEN", "name");
          }
          if (!result.ok) {
            if (result.code === "NOT_MANAGER") return apiError(403, result.code, "role");
            return apiError(result.code === "MEMBER_NOT_FOUND" ? 404 : 409, result.code, "memberId");
          }

          afterCommit(device.familyId);
          // The person whose role changed hears about it, unless they changed it themselves.
          if (result.changed && member.id !== device.memberId) {
            const { role } = result.member;
            setTimeout(() => pusher.sendRole(member.id, role), 0);
          }
          return Response.json({ member: { ...memberJson(result.member), role: result.member.role } });
        },
        "/api/families/current/link": (request) => {
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const familyKey = randomBytes(32).toString("base64url");
          if (!resetFamilyKey(db, device.memberId, familyKey)) return apiError(403, "NOT_MANAGER", null);
          afterCommit(device.familyId);
          return Response.json({ familyKey }, { status: 201 });
        },
        "/api/chores": async (request) => {
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          // Body first: a member removed while it uploads is refused.
          const body = await jsonBody(request);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const currentNow = now();
          const today = localDate(currentNow, device.timeZone);
          const checked = checkChoreFields(body, { partial: false, today });
          if (!checked.ok) return apiError(422, checked.code, checked.field);
          const { name, emoji, note, schedule, slots } = checked.value;
          const choreId = insertChore(db, {
            familyId: device.familyId,
            name,
            emoji,
            note,
            schedule: schedule.kind === "everyN" ? { ...schedule, anchorDate: today, fromLastDone: schedule.fromLastDone ?? false } : schedule,
            createdAt: currentNow,
            createdBy: device.memberId,
            private: checked.value.private ?? false,
          }, slots.map(({ time }) => time));
          return choreReply(choreId, today, 201, device);
        },
        "/api/chores/:choreId": async (
          request: BunRequest<"/api/chores/:choreId">,
        ) => {
          if (request.method !== "PATCH" && request.method !== "DELETE") {
            return apiError(404, "NOT_FOUND", null);
          }
          const body = request.method === "PATCH" ? await jsonBody(request) : {};
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const rawId = request.params.choreId;
          const choreId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
          // Managers pass for any id, so an unknown one still reads as 404 to them.
          if (!canManageChore(db, device.memberId, choreId)) return apiError(403, "NOT_MANAGER", null);
          // Someone else's private chore reads as missing, even to a manager.
          if (!Number.isSafeInteger(choreId) || !canSeeChore(db, device.memberId, choreId)) {
            return apiError(404, "CHORE_NOT_FOUND", "choreId");
          }
          const currentNow = now();

          if (request.method === "DELETE") {
            if (!deleteChore(db, choreId, currentNow)) return apiError(404, "CHORE_NOT_FOUND", "choreId");
            afterCommit(device.familyId, undefined, privateOwner(choreId));
            return new Response(null, { status: 204 });
          }

          const today = localDate(currentNow, device.timeZone);
          const checked = checkChoreFields(body, { partial: true, today });
          if (!checked.ok) return apiError(422, checked.code, checked.field);
          if (Object.keys(checked.value).length === 0) return apiError(422, "NOTHING_TO_CHANGE", null);
          if (checked.value.private !== undefined
            && !db.query("SELECT 1 FROM chore WHERE id = ? AND createdBy = ?").get(choreId, device.memberId)) {
            return apiError(403, "NOT_CREATOR", "private");
          }
          const wasPrivate = privateOwner(choreId) !== undefined;
          const result = updateChore(db, choreId, checked.value, today, currentNow);
          if (!result.ok) {
            return result.code === "CHORE_NOT_FOUND"
              ? apiError(404, result.code, "choreId")
              : apiError(422, result.code, "slots");
          }
          // Turning a chore shared or private changes everyone's view.
          return choreReply(choreId, today, 200, device, wasPrivate !== (privateOwner(choreId) !== undefined));
        },
        "/api/chores/:choreId/skip": (
          request: BunRequest<"/api/chores/:choreId/skip">,
        ) => {
          if (request.method !== "PUT" && request.method !== "DELETE") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const rawId = request.params.choreId;
          const choreId = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
          if (!Number.isSafeInteger(choreId)) return apiError(404, "CHORE_NOT_FOUND", "choreId");

          if (request.method === "PUT") {
            const result = skipTurn(db, choreId, device.memberId, now());
            if (!result.ok) {
              if (result.code === "ALREADY_SKIPPED") {
                return Response.json({ error: { code: result.code, field: "choreId" }, skip: result.skip }, { status: 409 });
              }
              return apiError(result.code === "CHORE_NOT_FOUND" ? 404 : 409, result.code, "choreId");
            }
            // No alert for a skip: live screens just refresh.
            if (result.created) afterCommit(device.familyId, undefined, privateOwner(choreId));
            return Response.json({ skip: result.skip }, { status: result.created ? 201 : 200 });
          }

          const result = unskipTurn(db, choreId, device.memberId, localDate(now(), device.timeZone));
          if (!result.ok) {
            if (result.code === "NOT_YOUR_SKIP") {
              return Response.json({ error: { code: result.code, field: "choreId" }, skip: result.skip }, { status: 403 });
            }
            return apiError(404, result.code, "choreId");
          }
          if (result.removed) afterCommit(device.familyId, undefined, privateOwner(choreId));
          return new Response(null, { status: 204 });
        },
        "/api/events": (request, routeServer) => {
          if (request.method !== "GET") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          return eventHub.response(request, routeServer, device.memberId, device.familyId, device.deviceKey);
        },
        "/api/invite-requests": async (request) => {
          if (request.method === "GET") {
            const device = currentDevice(request);
            if (!device) return apiError(401, "NO_ACCESS", null);
            if (!canInviteFamily(db, device.memberId)) return apiError(403, "NOT_OWNER", null);
            return Response.json({ requests: listInviteRequests(db), sentAuto: countAutoSent(db), sentByHand: countSentByHand(db), limit: AUTO_SEND_LIMIT });
          }
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          // A plain HTML form (the landing page without scripts) goes back to the page, not to JSON.
          const isForm = (request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
          const text = await request.text();
          const reply = (status: number, code: string | null, field: string | null) => isForm
            ? new Response(null, { status: 303, headers: { Location: status === 202 ? "/#asked" : status === 429 ? "/#ask-busy" : "/#ask-error" } })
            : status === 202 ? new Response(null, { status }) : apiError(status, code!, field);
          if (text.length > 4096) return reply(413, "TOO_BIG", null);
          let body: JsonRecord = {};
          try {
            body = isForm ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text);
          } catch {
            // An unreadable body fails the field checks below.
          }
          if (body === null || typeof body !== "object") body = {};
          // Bots fill every field; people never see this one.
          if (typeof body.website === "string" && body.website !== "") return reply(202, null, null);
          const name = typeof body.name === "string" ? cleanName(body.name) : "";
          if (name.length < 1 || [...name].length > 60) return reply(422, "INVALID", "name");
          const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
          if (email.length > 254 || !/^[\w.+'-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(email)) return reply(422, "INVALID", "email");
          const result = insertInviteRequest(db, name, email, now());
          if (result === "busy") return reply(429, "BUSY", null);
          if (typeof result === "number") answerInviteRequest(result, name, email);
          return reply(202, null, null);
        },
        "/api/invite-requests/:id": (request: BunRequest<"/api/invite-requests/:id">) => {
          if (request.method !== "DELETE") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          if (!canInviteFamily(db, device.memberId)) return apiError(403, "NOT_OWNER", null);
          return deleteInviteRequest(db, Number(request.params.id))
            ? new Response(null, { status: 204 })
            : apiError(404, "NOT_FOUND", null);
        },
        "/api/invite-requests/:id/send": async (request: BunRequest<"/api/invite-requests/:id/send">) => {
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          if (!canInviteFamily(db, device.memberId)) return apiError(403, "NOT_OWNER", null);
          if (!mail) return apiError(503, "MAIL_OFF", null);
          const id = Number(request.params.id);
          const waiting = getWaitingInviteRequest(db, id);
          if (!waiting || !markInviteRequestSent(db, id, now(), false)) return apiError(404, "NOT_FOUND", null);
          // A failed email leaves the request waiting, so the owner can try later.
          return await emailInviteLink(id, waiting) ? new Response(null, { status: 204 }) : apiError(502, "MAIL_FAILED", null);
        },
        "/api/invites": (request) => {
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          const device = currentDevice(request);
          if (!device) return apiError(401, "NO_ACCESS", null);
          const code = randomBytes(32).toString("base64url");
          if (!insertInvite(db, code, device.memberId, now())) return apiError(403, "NOT_OWNER", null);
          return Response.json({ code }, { status: 201 });
        },
        "/api/invites/:code": async (
          request: BunRequest<"/api/invites/:code">,
        ) => {
          const { code } = request.params;
          if (request.method === "GET") {
            const invite = getInvite(db, code);
            if (!invite) return apiError(404, "LINK_INVALID", "code");
            if (invite.usedAt !== null) return apiError(409, "INVITE_USED", "code");
            return Response.json({});
          }
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          return startFromBody(request, code);
        },
        "/api/config": (request) => request.method === "GET"
          ? Response.json({ openSignup })
          : apiError(404, "NOT_FOUND", null),
        "/api/families": async (request, routeServer) => {
          if (request.method !== "POST") return apiError(404, "NOT_FOUND", null);
          if (!openSignup) return apiError(403, "SIGNUP_CLOSED", null);
          if (!getFamily(db, 1)) return apiError(503, "NOT_SET_UP", null);
          return startFromBody(request, null, visitorAddress(request, routeServer.requestIP(request)?.address));
        },
        "/api/*": () => apiError(404, "NOT_FOUND", null),
        ...(opts.test ? {
          "/__test/now": async (request: Request) => {
            if (request.method !== "PUT") return new Response("Not Found", { status: 404 });
            const body = await jsonBody(request);
            if (body.now === null || typeof body.now === "number") {
              setNowOverride(body.now);
              if (body.now !== null) rewindTestDay(body.now);
              reminders.tick();
            }
            return new Response(null, { status: 204 });
          },
        } : {}),
      },
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
          return apiError(404, "NOT_FOUND", null);
        }
        if (url.pathname.startsWith("/__test/")) {
          return new Response("Not Found", { status: 404 });
        }
        if (!isPageMethod(request)) return new Response("Not Found", { status: 404 });

        const asset = builtAssetResponse(url.pathname);
        if (asset) return asset;

        return landingResponse(404, openSignup, undefined, opts.analyticsToken);
      },
    });
    backups = startBackups({ db, dataDir: opts.dataDir });
    // After Bun.serve binds, so a failed start never claims an alert it cannot send.
    // Same synchronous block, so the catch-up tick still runs before any request.
    reminders.start();
  } catch (error) {
    reminders.stop();
    backups?.stop();
    pusher.close();
    eventHub.close();
    db.close();
    throw error;
  }

  console.log(`DoneYet listening at ${server.url}`);
  (server as AppServer).pusher = pusher;
  (server as AppServer).reminders = reminders;
  (server as AppServer).mailIdle = () => mailing;
  const stopServer = server.stop.bind(server);
  let databaseClosed = false;
  server.stop = async (closeActiveConnections?: boolean) => {
    try {
      reminders.stop();
      pusher.close();
      backups?.stop();
      // Stop first: open streams closed before stop(true) leave it waiting forever.
      const stopping = stopServer(closeActiveConnections);
      eventHub.close();
      await stopping;
      // An email in flight still writes its result before the data closes.
      await mailing;
    } finally {
      if (!databaseClosed) {
        db.close();
        databaseClosed = true;
      }
    }
  };
  return server as AppServer;
}

/** On Railway, data off the volume is wiped by the next deploy, so the server must not start. */
export function volumeProblem(env: Record<string, string | undefined>, dataDir: string): string | null {
  if (!env.RAILWAY_ENVIRONMENT_NAME) return null;
  const mount = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!mount) return "Railway has no volume attached to this service.";
  const path = relative(resolve(mount), resolve(dataDir));
  if (path.startsWith("..") || isAbsolute(path)) return `The data folder ${dataDir} is not on the volume at ${mount}.`;
  return null;
}

if (import.meta.main) {
  const dataDir = process.env.TOGGLE_DATA_DIR ?? "./data";
  const problem = volumeProblem(process.env, dataDir);
  if (problem) {
    console.error(`Refusing to start: ${problem}`);
    process.exit(1);
  }
  startServer({
    dataDir,
    port: Number(process.env.PORT ?? DEFAULT_PORT),
    test: process.env.TOGGLE_TEST === "1",
    moveFrom: process.env.TOGGLE_MOVE_FROM || undefined,
    openSignup: process.env.TOGGLE_OPEN_SIGNUP === "1",
    visitorHeader: process.env.TOGGLE_VISITOR_HEADER || undefined,
    analyticsToken: process.env.TOGGLE_ANALYTICS_TOKEN || undefined,
    mail: process.env.RESEND_API_KEY
      ? { apiKey: process.env.RESEND_API_KEY, from: process.env.MAIL_FROM || undefined }
      // Test only: emails "go out" to the log, so e2e can use Send link with no network.
      : process.env.TOGGLE_TEST === "1" && process.env.TOGGLE_FAKE_MAIL === "1"
        ? { apiKey: "fake", fetch: (async (_url: string, init: RequestInit) => {
          console.log(`FAKE_MAIL ${String(init.body)}`);
          return Response.json({ id: "fake" });
        }) as unknown as typeof fetch }
        : undefined,
  });
}
