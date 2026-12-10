import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, type AddressInfo } from 'node:net';

/**
 * Many stories need a family with a known, controllable clock (day
 * rollover, "last night", exact H:mm strings) or a known-empty family
 * (setup, backup). The shared server from playwright.config.ts can't give
 * any one test that without breaking every other test racing it on the
 * same (date, slot) primary key — so those tests get their own
 * `bun src/setup.ts` + `bun src/server.ts` process on its own port and temp
 * dir instead.
 */

export function runSetup(dataDir: string, familyName = 'Smiths'): string {
  const env = { ...process.env, TOGGLE_TEST: '1', TOGGLE_DATA_DIR: dataDir };
  const result = spawnSync('bun', ['src/setup.ts', familyName], { env, encoding: 'utf8' });
  if (result.error) {
    throw new Error(`could not run "bun src/setup.ts": ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `"bun src/setup.ts" exited ${result.status}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  const match = result.stdout.match(/https:\/\/doneyet\.me\/join\/(\S+)/);
  if (!match) {
    throw new Error(`setup did not print a family link. stdout was:\n${result.stdout}`);
  }
  return match[1];
}

/**
 * Fresh families get no dog chore (the seed only runs when a family row
 * already exists) — so e2e seeds one straight into the DB via `bun -e`,
 * after setup has created the family. Returns the two slot ids so tests
 * that need them (alert tags) don't have to guess or read them back some
 * other way.
 */
export function seedDogChore(dataDir: string): { morningSlotId: number; eveningSlotId: number } {
  const script = `
    import { openDb, insertChore } from "./src/db";
    const db = openDb(process.env.TOGGLE_DATA_DIR);
    const choreId = insertChore(
      db,
      { familyId: 1, name: "Cho chó ăn", emoji: "🐕", note: null, schedule: { kind: "daily" }, createdAt: Date.now() },
      ["07:00", "19:00"],
    );
    const slots = db.query("SELECT id, time FROM slot WHERE choreId = ?").all(choreId);
    const morning = slots.find((s) => s.time === "07:00");
    const evening = slots.find((s) => s.time === "19:00");
    console.log(JSON.stringify({ morningSlotId: morning.id, eveningSlotId: evening.id }));
  `;
  const result = spawnSync('bun', ['-e', script], {
    env: { ...process.env, TOGGLE_DATA_DIR: dataDir },
    encoding: 'utf8',
  });
  if (result.error) {
    throw new Error(`could not seed the dog chore: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `seeding the dog chore exited ${result.status}.\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  const lastLine = result.stdout.trim().split('\n').pop() ?? '';
  return JSON.parse(lastLine);
}

/** Puts invite requests straight in the data, so none is emailed on arrival. */
export function seedInviteRequests(dataDir: string, requests: { name: string; email: string }[]): void {
  const script = `
    import { openDb, insertInviteRequest } from "./src/db";
    const db = openDb(process.env.TOGGLE_DATA_DIR);
    for (const [i, r] of ${JSON.stringify(requests)}.entries()) insertInviteRequest(db, r.name, r.email, Date.now() + i);
  `;
  const result = spawnSync('bun', ['-e', script], { env: { ...process.env, TOGGLE_DATA_DIR: dataDir }, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`seeding invite requests exited ${result.status}.\nstderr: ${result.stderr}`);
  }
}

export interface IsolatedServer {
  url: string;
  dataDir: string;
  familyKey: string;
  /** Sets the server's clock via the TOGGLE_TEST-only test hook. `null` resets it. */
  setNow(ms: number | null): Promise<void>;
  stop(): void;
}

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

export async function startIsolatedServer(
  options: { runSetup?: boolean; env?: Record<string, string> } = {},
): Promise<IsolatedServer> {
  const shouldRunSetup = options.runSetup ?? true;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'toggle-e2e-iso-'));
  const port = await freePort();
  const familyKey = shouldRunSetup ? runSetup(dataDir) : '';

  const env = {
    ...process.env,
    PORT: String(port),
    TOGGLE_TEST: '1',
    TOGGLE_DATA_DIR: dataDir,
    ...options.env,
  };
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
    familyKey,
    async setNow(ms: number | null) {
      const res = await fetch(`${url}/__test/now`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ now: ms }),
      });
      if (!res.ok) {
        throw new Error(`PUT /__test/now failed: ${res.status} ${await res.text()}`);
      }
    },
    stop() {
      child.kill();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
