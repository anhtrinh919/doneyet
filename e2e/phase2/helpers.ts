import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';

/**
 * Phase-2-only test plumbing. None of the interfaces or screens here exist
 * yet (see spec/phase-2-family-and-chores/contract.md) — every helper below
 * just drives the real HTTP interfaces the contract describes, or spins up
 * the real `bun src/server.ts` process, the same way e2e/helpers/*.ts does
 * for phase 1. Nothing here is a stand-in for the missing behaviour.
 */

// ---- Direct HTTP calls against the phase-2 interfaces ----
//
// Made through the page's own APIRequestContext so they ride on its
// `toggle_device` cookie exactly like the product's own fetches do. `url`
// must be absolute (e.g. `${isolatedServer.url}/api/chores`) — the phone
// project's configured baseURL points at the shared server, which most
// phase-2 tests must not touch.

export type ApiResult = { status: number; json: any };

export async function apiCall(
  page: Page,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  body?: unknown,
): Promise<ApiResult> {
  const res = await page.request.fetch(url, {
    method,
    data: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status(), json };
}

export function createChore(page: Page, baseUrl: string, fields: Record<string, unknown>) {
  return apiCall(page, 'POST', `${baseUrl}/api/chores`, fields);
}
export function patchChore(page: Page, baseUrl: string, choreId: number, fields: Record<string, unknown>) {
  return apiCall(page, 'PATCH', `${baseUrl}/api/chores/${choreId}`, fields);
}
export function deleteChore(page: Page, baseUrl: string, choreId: number) {
  return apiCall(page, 'DELETE', `${baseUrl}/api/chores/${choreId}`);
}
export function setMemberRole(page: Page, baseUrl: string, memberId: number, role: 'manager' | 'member') {
  return apiCall(page, 'PATCH', `${baseUrl}/api/members/${memberId}`, { role });
}
export function removeMember(page: Page, baseUrl: string, memberId: number) {
  return apiCall(page, 'DELETE', `${baseUrl}/api/members/${memberId}`);
}
export function resetFamilyLink(page: Page, baseUrl: string) {
  return apiCall(page, 'POST', `${baseUrl}/api/families/current/link`, {});
}
export function getToday(page: Page, baseUrl: string) {
  return apiCall(page, 'GET', `${baseUrl}/api/today`);
}

/** A minimal, contract-valid POST /api/chores body — a daily chore with one
 * time — so tests only need to override what the story is actually about. */
export function dailyChoreFields(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Tưới cây',
    emoji: '🌿',
    note: null,
    schedule: { kind: 'daily' },
    slots: [{ time: '09:00' }],
    ...overrides,
  };
}

// ---- Migration story: a real version-0 (phase-1) file, then a real restart ----

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await fetch(url);
      return;
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  throw new Error(`server at ${url} did not come up within ${timeoutMs}ms: ${String(lastError)}`);
}

export interface SeededServer {
  url: string;
  dataDir: string;
  stop(): void;
}

// The exact phase-1 (pre-migration) schema — copied from tests/migrate.test.ts,
// the source of truth for what a real phase-1 file looked like.
const PHASE_1_SCHEMA = `
  CREATE TABLE family (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    familyKey TEXT NOT NULL,
    vapidPublicKey TEXT NOT NULL,
    vapidPrivateKey TEXT NOT NULL,
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE member (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    nameKey TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    emoji TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('en', 'vi')),
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE device (
    id INTEGER PRIMARY KEY,
    memberId INTEGER NOT NULL REFERENCES member(id),
    deviceKey TEXT NOT NULL UNIQUE,
    pushEndpoint TEXT UNIQUE,
    pushP256dh TEXT,
    pushAuth TEXT,
    createdAt INTEGER NOT NULL
  );
  CREATE TABLE mark (
    date TEXT NOT NULL,
    slot TEXT NOT NULL CHECK (slot IN ('morning', 'evening')),
    memberId INTEGER NOT NULL REFERENCES member(id),
    markedAt INTEGER NOT NULL,
    PRIMARY KEY (date, slot)
  );
`;

export interface PhaseOneMember {
  id: number;
  name: string;
}

export interface PhaseOneMark {
  date: string;
  slot: 'morning' | 'evening';
  memberId: number;
  markedAt: number;
}

/**
 * Builds a real phase-1 database file (user_version 0, no chore/slot
 * tables) directly into a fresh dataDir — the file a real phase-1 server
 * would have left behind. A phase-2 server can no longer write phase-1
 * rows through its own UI or API, so the migration story has to start from
 * a file built like this one, not from taps against the new server.
 */
export function buildPhaseOneFile(
  dataDir: string,
  familyKey: string,
  members: PhaseOneMember[],
  marks: PhaseOneMark[],
): void {
  const script = `
    import { Database } from "bun:sqlite";
    import path from "node:path";
    const db = new Database(path.join(${JSON.stringify(dataDir)}, "toggle.sqlite"), { create: true });
    db.run("PRAGMA journal_mode = WAL");
    db.run(${JSON.stringify(PHASE_1_SCHEMA)});
    db.run(
      "INSERT INTO family VALUES (1, ?, 'pub', 'priv', ?)",
      [${JSON.stringify(familyKey)}, Date.now()],
    );
    for (const m of ${JSON.stringify(members)}) {
      db.run(
        "INSERT INTO member VALUES (?, ?, ?, '#F4C6D3', '🌸', 'vi', ?)",
        [m.id, m.name, m.name.toLowerCase(), Date.now()],
      );
    }
    for (const mk of ${JSON.stringify(marks)}) {
      db.run("INSERT INTO mark VALUES (?, ?, ?, ?)", [mk.date, mk.slot, mk.memberId, mk.markedAt]);
    }
    db.close();
  `;
  const result = spawnSync('bun', ['-e', script], { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`could not build the phase-1 file: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `building the phase-1 file exited ${result.status}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
}

/** Asks the OS for a free port, so a server already running here is never hit. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** Starts the real server against a data dir that may already hold a
 * database — unlike e2e/helpers/server.ts's startIsolatedServer, this never
 * runs `bun run setup` and never deletes the dir on stop(), since the
 * migration story is about the server's own migration-on-open (which runs
 * inside `openDb`, i.e. on this exact call) against a file a previous
 * server run built, not about first-time setup. */
export async function startServerOnDir(dataDir: string): Promise<SeededServer> {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), TOGGLE_TEST: '1', TOGGLE_DATA_DIR: dataDir };
  const child: ChildProcess = spawn('bun', ['src/server.ts'], { env, stdio: 'pipe' });
  const url = `http://localhost:${port}`;

  let startupOutput = '';
  child.stdout?.on('data', (chunk) => (startupOutput += chunk.toString()));
  child.stderr?.on('data', (chunk) => (startupOutput += chunk.toString()));
  const exitedEarly = new Promise<never>((_, reject) => {
    child.once('exit', (code) => {
      reject(new Error(`"bun src/server.ts" exited early (code ${code}).\nOutput:\n${startupOutput}`));
    });
  });

  await Promise.race([waitForHttp(url), exitedEarly]);

  return {
    url,
    dataDir,
    stop() {
      child.kill();
    },
  };
}

export function freshDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'toggle-e2e-p2-'));
}

export function removeDataDir(dataDir: string): void {
  rmSync(dataDir, { recursive: true, force: true });
}

/** Sets a running server's clock via its TOGGLE_TEST-only test hook, given
 * its base URL directly (for use after a restart, when no `isolatedServer`
 * fixture is around to offer its own `setNow`). */
export async function setTestNow(baseUrl: string, ms: number | null): Promise<void> {
  const res = await fetch(`${baseUrl}/__test/now`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ now: ms }),
  });
  if (!res.ok) {
    throw new Error(`PUT /__test/now failed: ${res.status} ${await res.text()}`);
  }
}
