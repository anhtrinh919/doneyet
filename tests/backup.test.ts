import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startBackups, msUntilNext0300 } from "../src/backup";
import { openDb } from "../src/db";
import { startServer } from "../src/server";

const directories: string[] = [];
const servers: ReturnType<typeof startServer>[] = [];
const FIXED_NOW = Date.UTC(2026, 8, 27, 0, 12);
const TODAY = "2026-09-27";

function dataDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "toggle-backup-"));
  directories.push(directory);
  return directory;
}

function addMark(db: Database): void {
  db.run("INSERT INTO family (familyKey, vapidPublicKey, vapidPrivateKey, createdAt, name) VALUES ('k', 'p', 'q', ?, 'Smiths')", [FIXED_NOW]);
  db.run("INSERT INTO member (name, nameKey, color, emoji, language, createdAt, familyId) VALUES (?, ?, ?, ?, ?, ?, 1)", [
    "An", "an", "#F4C6D3", "🌸", "vi", FIXED_NOW,
  ]);
  db.run("INSERT INTO chore (name, emoji, scheduleKind, createdAt) VALUES (?, ?, ?, ?)", [
    "Cho chó ăn", "🐕", "daily", FIXED_NOW,
  ]);
  db.run("INSERT INTO slot (choreId, time) VALUES (?, ?)", [1, "07:00"]);
  db.run("INSERT INTO mark (date, slotId, memberId, markedAt) VALUES (?, ?, ?, ?)", [
    TODAY, 1, 1, FIXED_NOW,
  ]);
}

async function waitUntil(condition: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error("Condition was not met in time");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

afterEach(async () => {
  while (servers.length) await servers.pop()!.stop(true);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("nightly backups", () => {
  test("creates today's consistent copy when starting with a mark", () => {
    const dataDir = dataDirectory();
    const db = openDb(dataDir);
    addMark(db);
    const backup = startBackups({ db, dataDir, now: () => FIXED_NOW });
    const backupPath = join(dataDir, "backups", "toggle-2026-09-27.sqlite");

    expect(existsSync(backupPath)).toBe(true);
    const copied = new Database(backupPath, { readonly: true });
    try {
      expect(copied.query("SELECT date, slotId, memberId, markedAt FROM mark").all()).toEqual([
        { date: TODAY, slotId: 1, memberId: 1, markedAt: FIXED_NOW },
      ]);
    } finally {
      copied.close();
      backup.stop();
      db.close();
    }
  });

  test("leaves today's existing copy untouched", () => {
    const dataDir = dataDirectory();
    const db = openDb(dataDir);
    const backupsDir = join(dataDir, "backups");
    const backupPath = join(backupsDir, "toggle-2026-09-27.sqlite");
    mkdirSync(backupsDir);
    writeFileSync(backupPath, "already copied");
    const originalBytes = readFileSync(backupPath);
    const originalMtime = statSync(backupPath).mtimeMs;
    const logs: string[] = [];

    const backup = startBackups({ db, dataDir, now: () => FIXED_NOW, log: (line) => logs.push(line) });
    expect(readFileSync(backupPath)).toEqual(originalBytes);
    expect(statSync(backupPath).mtimeMs).toBe(originalMtime);
    expect(logs).toEqual([]);
    backup.stop();
    db.close();
  });

  test("calculates the next 03:00 run in the server's zone (tests pin TZ to Asia/Ho_Chi_Minh)", () => {
    expect(msUntilNext0300(Date.UTC(2026, 8, 26, 19, 59, 59))).toBe(1_000);
    expect(msUntilNext0300(Date.UTC(2026, 8, 26, 20, 0, 0))).toBe(24 * 60 * 60 * 1_000);
    expect(msUntilNext0300(Date.UTC(2026, 8, 27, 5, 0, 0))).toBe(15 * 60 * 60 * 1_000);
  });

  test("the run and the copy's date follow TZ, and 03:00 holds across daylight saving", () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      // 02:59:59 EDT on 27 September.
      expect(msUntilNext0300(Date.UTC(2026, 8, 27, 6, 59, 59))).toBe(1_000);
      // 00:30 EDT on 1 November; clocks go back at 02:00, so 03:00 EST is 3.5 hours away.
      expect(msUntilNext0300(Date.UTC(2026, 10, 1, 4, 30))).toBe(3.5 * 60 * 60 * 1_000);
      // 01:00 EST on 8 March; clocks jump to 03:00 at 02:00, so 03:00 EDT is 1 hour away.
      expect(msUntilNext0300(Date.UTC(2026, 2, 8, 6, 0))).toBe(60 * 60 * 1_000);
      const dataDir = dataDirectory();
      const db = openDb(dataDir);
      // 20:12 EDT on 26 September, already the 27th in Asia.
      startBackups({ db, dataDir, now: () => FIXED_NOW }).stop();
      db.close();
      expect(existsSync(join(dataDir, "backups", "toggle-2026-09-26.sqlite"))).toBe(true);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  test("logs a backup failure without throwing, and the server still responds", async () => {
    const dataDir = dataDirectory();
    const db = openDb(dataDir);
    writeFileSync(join(dataDir, "backups"), "not a directory");
    const logs: string[] = [];

    let backup: ReturnType<typeof startBackups> | undefined;
    expect(() => {
      backup = startBackups({ db, dataDir, now: () => FIXED_NOW, log: (line) => logs.push(line) });
    }).not.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toStartWith("BACKUP_FAILED ");
    backup!.stop();
    db.close();

    const server = startServer({ test: true, port: 0, dataDir });
    servers.push(server);
    expect((await fetch(new URL("/api/today", server.url))).status).toBe(401);
  });

  test("keeps old copies", () => {
    const dataDir = dataDirectory();
    const db = openDb(dataDir);
    const oldPath = join(dataDir, "backups", "toggle-2020-01-01.sqlite");
    mkdirSync(join(dataDir, "backups"));
    writeFileSync(oldPath, "old copy");

    const backup = startBackups({ db, dataDir, now: () => FIXED_NOW });
    expect(readFileSync(oldPath, "utf8")).toBe("old copy");
    expect(existsSync(join(dataDir, "backups", "toggle-2026-09-27.sqlite"))).toBe(true);
    backup.stop();
    db.close();
  });

  test("schedules another Vietnam date after 03:00", async () => {
    const dataDir = dataDirectory();
    const db = openDb(dataDir);
    const base = Date.UTC(2026, 8, 26, 19, 59, 59, 950);
    let calls = 0;
    const now = () => calls++ < 2 ? base : base + 24 * 60 * 60 * 1_000;
    const backup = startBackups({ db, dataDir, now });

    await waitUntil(() => existsSync(join(dataDir, "backups", "toggle-2026-09-28.sqlite")));
    backup.stop();
    db.close();
  });
});
