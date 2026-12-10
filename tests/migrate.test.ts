import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertMember, listInviteRequests, openDb, scheduleFromRow, type ChoreRow } from "../src/db";
import { setNowOverride } from "../src/time";

const directories: string[] = [];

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

function dataDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "toggle-migrate-"));
  directories.push(directory);
  return directory;
}

function phaseOneFile(memberIds = [1, 2]): string {
  const dir = dataDirectory();
  const raw = new Database(join(dir, "toggle.sqlite"), { create: true });
  raw.run("PRAGMA journal_mode = WAL");
  raw.run(PHASE_1_SCHEMA);
  raw.run("INSERT INTO family VALUES (1, 'key', 'pub', 'priv', 1)");
  const names: Record<number, string> = { 1: "Papa", 2: "Mom", 3: "Kid" };
  for (const id of memberIds) {
    raw.run("INSERT INTO member VALUES (?, ?, ?, '#F4C6D3', '🌸', 'vi', 1)", [id, names[id]!, names[id]!.toLowerCase()]);
  }
  if (memberIds[1] !== undefined) {
    raw.run("INSERT INTO mark VALUES ('2026-09-26', 'evening', ?, 1000)", [memberIds[1]]);
  }
  if (memberIds[0] !== undefined) {
    raw.run("INSERT INTO mark VALUES ('2026-09-27', 'morning', ?, 2000)", [memberIds[0]]);
  }
  raw.close();
  return dir;
}

function inspect<T>(dir: string, read: (db: Database) => T): T {
  const db = new Database(join(dir, "toggle.sqlite"));
  try {
    return read(db);
  } finally {
    db.close();
  }
}

// "v10" sorts after "v9", not before "v2".
const byVersion = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const userVersion = (db: Database) =>
  db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
const markColumns = (db: Database) =>
  db.query<{ name: string }, []>("PRAGMA table_info(mark)").all().map((column) => column.name);
const choreCount = (db: Database) =>
  db.query<{ n: number }, []>("SELECT count(*) AS n FROM chore").get()!.n;

afterEach(() => {
  setNowOverride(null);
  while (directories.length) rmSync(directories.pop()!, { recursive: true, force: true });
});

describe("migration to version 1", () => {
  test("turns a phase-1 file into chores, slots and roles, after a backup", () => {
    const dir = phaseOneFile();
    openDb(dir).close();

    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT id, name, emoji, note, scheduleKind, paused, deletedAt FROM chore").all()).toEqual([
        { id: 1, name: "Cho chó ăn", emoji: "🐕", note: null, scheduleKind: "daily", paused: 0, deletedAt: null },
      ]);
      expect(db.query("SELECT id, choreId, time FROM slot ORDER BY id").all()).toEqual([
        { id: 1, choreId: 1, time: "07:00" },
        { id: 2, choreId: 1, time: "19:00" },
      ]);
      expect(db.query("SELECT date, slotId, memberId, markedAt FROM mark ORDER BY date").all()).toEqual([
        { date: "2026-09-26", slotId: 2, memberId: 2, markedAt: 1000 },
        { date: "2026-09-27", slotId: 1, memberId: 1, markedAt: 2000 },
      ]);
      expect(db.query("SELECT id, role FROM member ORDER BY id").all()).toEqual([
        { id: 1, role: "manager" },
        { id: 2, role: "member" },
      ]);
      expect(db.query("SELECT ownerMemberId FROM family").get()).toEqual({ ownerMemberId: 1 });
    });

    const backups = readdirSync(join(dir, "backups")).filter((name) => name.startsWith("toggle-pre-v1-"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^toggle-pre-v1-\d+\.sqlite$/);
    const backup = new Database(join(dir, "backups", backups[0]!), { readonly: true });
    try {
      expect(userVersion(backup)).toBe(0);
      expect(markColumns(backup)).toContain("slot");
    } finally {
      backup.close();
    }

    openDb(dir).close();
    inspect(dir, (db) => expect(choreCount(db)).toBe(1));
    expect(readdirSync(join(dir, "backups"))).toHaveLength(11);
  });

  test("migrates a family with no members once across repeated opens", () => {
    const dir = phaseOneFile([]);

    openDb(dir).close();
    openDb(dir).close();

    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT name FROM chore").all()).toEqual([{ name: "Cho chó ăn" }]);
      expect(db.query("SELECT time FROM slot ORDER BY id").all()).toEqual([
        { time: "07:00" },
        { time: "19:00" },
      ]);
      expect(db.query("SELECT ownerMemberId FROM family").get()).toEqual({ ownerMemberId: null });
    });
    expect(readdirSync(join(dir, "backups"))).toHaveLength(11);
  });

  test("two processes starting at once migrate once", async () => {
    const dir = phaseOneFile();
    const script = `import { openDb } from ${JSON.stringify(join(import.meta.dir, "../src/db"))}; openDb(${JSON.stringify(dir)}).close();`;
    const runs = [0, 1].map(() => Bun.spawn(["bun", "-e", script], { stdout: "ignore", stderr: "inherit" }));
    expect(await Promise.all(runs.map((run) => run.exited))).toEqual([0, 0]);
    inspect(dir, (db) => expect(choreCount(db)).toBe(1));
  });

  test("a fresh dir gets version 8, no chores and no backup", () => {
    const dir = dataDirectory();
    openDb(dir).close();
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      expect(choreCount(db)).toBe(0);
      expect(db.query("SELECT count(*) AS n FROM slotDay").get()).toEqual({ n: 0 });
      expect(db.query<{ name: string }, []>("PRAGMA table_info(slotDay)").all().map((column) => column.name)).toContain("overdueSentOn");
      expect(db.query("SELECT count(*) AS n FROM mute").get()).toEqual({ n: 0 });
    });
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  test("a backups path that is a file stops the migration", () => {
    const dir = phaseOneFile();
    writeFileSync(join(dir, "backups"), "not a directory");
    expect(() => openDb(dir)).toThrow(/^Backup before migration to v1 failed: EEXIST/);
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(0);
      expect(markColumns(db)).toContain("slot");
    });
  });

  test("a failed VACUUM INTO stops the migration and leaves no partial backup", async () => {
    const dir = phaseOneFile();
    const raw = new Database(join(dir, "toggle.sqlite"));
    // A 300 KB row makes the backup larger than the 100 KB file-size limit below.
    raw.run("INSERT INTO device (memberId, deviceKey, pushEndpoint, createdAt) VALUES (1, 'dk', ?, 1)", ["x".repeat(300_000)]);
    raw.close();
    // Ignored SIGXFSZ survives exec, so a write past the limit fails with EFBIG instead of killing bun.
    const script = `import { openDb } from ${JSON.stringify(join(import.meta.dir, "../src/db"))};
      try { openDb(${JSON.stringify(dir)}); } catch (error) { console.log(error.message); process.exit(3); }`;
    const run = Bun.spawn(["bash", "-c", `trap '' XFSZ; ulimit -f 100; exec bun -e "$0"`, script], { stdout: "pipe", stderr: "inherit" });
    expect(await run.exited).toBe(3);
    expect((await new Response(run.stdout).text()).trim()).toBe("Backup before migration to v1 failed: disk I/O error");
    expect(readdirSync(join(dir, "backups"))).toEqual([]);
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(0);
      expect(markColumns(db)).toContain("slot");
    });
  });

  test("a file without member 1 changes nothing and takes no backup", () => {
    const dir = phaseOneFile([2, 3]);
    expect(() => openDb(dir)).toThrow("Migration to v1 stopped: members exist but member 1 does not");
    expect(existsSync(join(dir, "backups"))).toBe(false);
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(0);
      expect(db.query("SELECT name FROM sqlite_master WHERE name = 'chore'").all()).toEqual([]);
      expect(markColumns(db)).toContain("slot");
    });
  });
});

const vn = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);

/** The chore table as versions 1–5 left it (5 added createdBy and private at the end). */
const V5_CHORE = `
  CREATE TABLE chore_v5 (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(name) > 0),
    emoji TEXT NOT NULL,
    note TEXT,
    scheduleKind TEXT NOT NULL CHECK (scheduleKind IN ('daily', 'weekdays', 'everyNDays', 'monthly')),
    weekdays INTEGER CHECK (weekdays BETWEEN 1 AND 127),
    everyN INTEGER CHECK (everyN >= 1),
    anchorDate TEXT,
    monthDay INTEGER CHECK (monthDay BETWEEN 1 AND 31),
    paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
    pausedUntil TEXT CHECK (pausedUntil IS NULL OR paused = 1),
    deletedAt INTEGER,
    createdAt INTEGER NOT NULL,
    createdBy INTEGER,
    private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1)),
    CHECK ((scheduleKind = 'weekdays') = (weekdays IS NOT NULL)),
    CHECK ((scheduleKind = 'everyNDays') = (everyN IS NOT NULL)),
    CHECK ((scheduleKind = 'everyNDays') = (anchorDate IS NOT NULL)),
    CHECK ((scheduleKind = 'monthly') = (monthDay IS NOT NULL))
  )
`;

/** The member and family tables as versions 1–6 left them. */
const V6_MEMBER = `
  CREATE TABLE member_v6 (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    nameKey TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL,
    emoji TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('en', 'vi')),
    createdAt INTEGER NOT NULL,
    role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('manager', 'member')),
    removedAt INTEGER
  )
`;
const V6_FAMILY = `
  CREATE TABLE family_v6 (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    familyKey TEXT NOT NULL,
    vapidPublicKey TEXT NOT NULL,
    vapidPrivateKey TEXT NOT NULL,
    createdAt INTEGER NOT NULL,
    ownerMemberId INTEGER REFERENCES member(id),
    recordedThrough TEXT
  )
`;

/** Rebuilds a current file in its version-6 shape: no family names, family ids or invites. */
function backToV6(raw: Database): void {
  raw.run("DROP TABLE invite");
  const rebuild = (table: string, create: string) => {
    raw.run(create);
    const columns = raw.query<{ name: string }, []>(`PRAGMA table_info(${table}_v6)`).all().map(({ name }) => name).join(", ");
    raw.run(`INSERT INTO ${table}_v6 (${columns}) SELECT ${columns} FROM ${table}`);
    raw.run(`DROP TABLE ${table}`);
    raw.run(`ALTER TABLE ${table}_v6 RENAME TO ${table}`);
  };
  const { sql } = raw.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name = 'chore'").get()!;
  rebuild("chore", sql.replace(/^CREATE TABLE "?chore"?/u, "CREATE TABLE chore_v6").replace(/,\s*familyId INTEGER REFERENCES family\(id\)/u, ""));
  rebuild("member", V6_MEMBER);
  rebuild("family", V6_FAMILY);
}

/** Rebuilds a current file's chore table in its version-5 shape. Only daily and weekday chores carry over. */
function choresBackToV5(raw: Database): void {
  backToV6(raw);
  raw.run("ALTER TABLE slotDay DROP COLUMN allDay");
  raw.run(V5_CHORE);
  raw.run(`
    INSERT INTO chore_v5 (id, name, emoji, note, scheduleKind, weekdays, paused, pausedUntil, deletedAt, createdAt, createdBy, private)
    SELECT id, name, emoji, note, scheduleKind, weekdays, paused, pausedUntil, deletedAt, createdAt, createdBy, private FROM chore
  `);
  raw.run("DROP TABLE chore");
  raw.run("ALTER TABLE chore_v5 RENAME TO chore");
}

/** A version-1 file: family created 2026-09-25, one daily 07:00 chore, marked 2026-09-26. */
function versionOneFile(): string {
  const dir = phaseOneFile([1]);
  openDb(dir).close();
  rmSync(join(dir, "backups"), { recursive: true });
  const raw = new Database(join(dir, "toggle.sqlite"));
  choresBackToV5(raw);
  raw.run("DROP TABLE skip");
  raw.run("ALTER TABLE chore DROP COLUMN private");
  raw.run("DROP TABLE slotDay");
  raw.run("DROP TABLE mute");
  raw.run("ALTER TABLE family DROP COLUMN recordedThrough");
  raw.run("ALTER TABLE chore DROP COLUMN createdBy");
  raw.run("DELETE FROM mark");
  raw.run("DELETE FROM slot WHERE time = '19:00'");
  raw.run("UPDATE family SET createdAt = ?", [vn("2026-09-25", "09:00")]);
  raw.run("UPDATE chore SET createdAt = ?", [vn("2026-09-25", "09:05")]);
  raw.run("INSERT INTO mark VALUES ('2026-09-26', 1, 1, ?)", [vn("2026-09-26", "07:20")]);
  raw.run("DROP TABLE IF EXISTS invite_request");
  raw.run("PRAGMA user_version = 1");
  raw.close();
  return dir;
}

describe("migration to version 2", () => {
  test("records every past date as skipped, after a backup", () => {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();

    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT * FROM slotDay ORDER BY date").all()).toEqual([
        { date: "2026-09-25", slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 0, allDay: 0 },
        { date: "2026-09-26", slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 0, allDay: 0 },
        { date: "2026-09-27", slotId: 1, time: "07:00", paused: 0, reminder: "skipped", late: "skipped", overdueSentOn: null, lateStart: 0, allDay: 0 },
      ]);
      expect(db.query("SELECT recordedThrough FROM family").get()).toEqual({ recordedThrough: "2026-09-27" });
      expect(db.query("SELECT count(*) AS n FROM mute").get()).toEqual({ n: 0 });
    });
    const backups = readdirSync(join(dir, "backups")).filter((name) => name.startsWith("toggle-pre-v2-"));
    expect(backups).toHaveLength(1);

    openDb(dir).close();
    expect(readdirSync(join(dir, "backups"))).toHaveLength(10);
  });

  test("past rows follow creation, slot removal and the current schedule", () => {
    const dir = versionOneFile();
    const raw = new Database(join(dir, "toggle.sqlite"));
    // Slot 10 on chore 1 removed on 2026-09-26, so its last row is 2026-09-25; chore 2 created 2026-09-26; chore 3 due Saturdays only.
    raw.run("INSERT INTO slot (id, choreId, time, removedAt) VALUES (10, 1, '12:00', ?)", [vn("2026-09-26", "20:00")]);
    raw.run("INSERT INTO chore (id, name, emoji, scheduleKind, createdAt) VALUES (2, 'B', '🪴', 'daily', ?)", [vn("2026-09-26", "09:00")]);
    raw.run("INSERT INTO slot (id, choreId, time) VALUES (11, 2, '08:00')");
    raw.run("INSERT INTO chore (id, name, emoji, scheduleKind, weekdays, createdAt) VALUES (3, 'C', '🪴', 'weekdays', 32, ?)", [vn("2026-09-25", "09:00")]);
    raw.run("INSERT INTO slot (id, choreId, time) VALUES (12, 3, '18:00')");
    raw.close();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    inspect(dir, (db) => {
      expect(db.query("SELECT date, slotId, time FROM slotDay ORDER BY date, slotId").all()).toEqual([
        { date: "2026-09-25", slotId: 1, time: "07:00" },
        { date: "2026-09-25", slotId: 10, time: "12:00" },
        { date: "2026-09-26", slotId: 1, time: "07:00" },
        { date: "2026-09-26", slotId: 11, time: "08:00" },
        { date: "2026-09-26", slotId: 12, time: "18:00" },
        { date: "2026-09-27", slotId: 1, time: "07:00" },
        { date: "2026-09-27", slotId: 11, time: "08:00" },
      ]);
    });
  });

  test("a deleted chore keeps only its marked dates", () => {
    const dir = versionOneFile();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("UPDATE chore SET deletedAt = ?", [vn("2026-09-25", "20:00")]);
    raw.close();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    inspect(dir, (db) => {
      expect(db.query("SELECT date FROM slotDay ORDER BY date").all()).toEqual([{ date: "2026-09-26" }]);
    });
  });

  test("a family started today gets no rows and no recordedThrough", () => {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-25", "22:00"));
    openDb(dir).close();
    inspect(dir, (db) => {
      expect(db.query("SELECT count(*) AS n FROM slotDay").get()).toEqual({ n: 0 });
      expect(db.query("SELECT recordedThrough FROM family").get()).toEqual({ recordedThrough: null });
    });
  });

  test("a failed backup stops the migration at version 1", () => {
    const dir = versionOneFile();
    writeFileSync(join(dir, "backups"), "not a directory");
    expect(() => openDb(dir)).toThrow(/^Backup before migration to v2 failed: EEXIST/);
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(1);
      expect(db.query("SELECT name FROM sqlite_master WHERE name = 'slotDay'").all()).toEqual([]);
    });
  });
});

describe("migration to version 3", () => {
  test("adds chore.createdBy, empty for existing chores, after a backup", () => {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT createdBy FROM chore").all()).toEqual([{ createdBy: null }]);
    });
    expect(readdirSync(join(dir, "backups")).filter((name) => name.startsWith("toggle-pre-v3-"))).toHaveLength(1);
    openDb(dir).close();
    expect(readdirSync(join(dir, "backups"))).toHaveLength(10);
  });
});

describe("migration to version 4", () => {
  test("backs up version 3 before adding overdueSentOn and lateStart and upgrades only once", () => {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    const columns = raw.query<{ name: string }, []>("PRAGMA table_info(slotDay)").all();
    for (const name of ["overdueSentOn", "lateStart"]) {
      if (columns.some((column) => column.name === name)) raw.run(`ALTER TABLE slotDay DROP COLUMN ${name}`);
    }
    choresBackToV5(raw);
    raw.run("DROP TABLE skip");
    raw.run("ALTER TABLE chore DROP COLUMN private");
    raw.run("DROP TABLE IF EXISTS invite_request");
    raw.run("PRAGMA user_version = 3");
    const before = raw.query("SELECT * FROM slotDay ORDER BY date, slotId").all();
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });

    openDb(dir).close();
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT * FROM slotDay ORDER BY date, slotId").all()).toEqual(before.map((row) => ({ ...row as object, overdueSentOn: null, lateStart: 0, allDay: 0 })));
    });
    const backups = readdirSync(join(dir, "backups")).sort(byVersion);
    expect(backups).toHaveLength(8);
    expect(backups[0]).toMatch(/^toggle-pre-v4-\d+\.sqlite$/);
    expect(backups[1]).toMatch(/^toggle-pre-v5-\d+\.sqlite$/);
    expect(backups[2]).toMatch(/^toggle-pre-v6-\d+\.sqlite$/);
    expect(backups[3]).toMatch(/^toggle-pre-v7-\d+\.sqlite$/);
    expect(backups[4]).toMatch(/^toggle-pre-v8-\d+\.sqlite$/);
    const backup = new Database(join(dir, "backups", backups[0]!), { readonly: true });
    try {
      expect(userVersion(backup)).toBe(3);
      expect(backup.query("SELECT * FROM slotDay ORDER BY date, slotId").all()).toEqual(before);
    } finally { backup.close(); }
    openDb(dir).close();
    expect(readdirSync(join(dir, "backups")).sort(byVersion)).toEqual(backups);
  });
});

describe("version 1 table rules", () => {
  const migrated = () => openDb(phaseOneFile());
  const addChore = (db: Database, kind: string, weekdays: number | null, paused: number, pausedUntil: string | null) =>
    db.run(
      "INSERT INTO chore (name, emoji, scheduleKind, weekdays, paused, pausedUntil, createdAt) VALUES ('Tưới cây', '🪴', ?, ?, ?, ?, 1)",
      [kind, weekdays, paused, pausedUntil],
    );

  test("a chore never holds two live slots at the same time", () => {
    const db = migrated();
    expect(() => db.run("INSERT INTO slot (choreId, time) VALUES (1, '07:00')")).toThrow(
      "UNIQUE constraint failed: slot.choreId, slot.time",
    );
    db.run("UPDATE slot SET removedAt = 5 WHERE id = 1");
    db.run("INSERT INTO slot (choreId, time) VALUES (1, '07:00')");
    expect(db.query("SELECT id, time, removedAt FROM slot WHERE time = '07:00' ORDER BY id").all()).toEqual([
      { id: 1, time: "07:00", removedAt: 5 },
      { id: 3, time: "07:00", removedAt: null },
    ]);
    db.close();
  });

  test("slot times stop at 23:59", () => {
    const db = migrated();
    expect(() => db.run("INSERT INTO slot (choreId, time) VALUES (1, '24:00')")).toThrow("CHECK constraint failed");
    db.run("INSERT INTO slot (choreId, time) VALUES (1, '23:59')");
    db.close();
  });

  test("schedule and pause columns follow their kind", () => {
    const db = migrated();
    expect(() => addChore(db, "weekdays", null, 0, null)).toThrow("CHECK constraint failed");
    expect(() => addChore(db, "daily", 3, 0, null)).toThrow("CHECK constraint failed");
    expect(() => addChore(db, "daily", null, 0, "2026-10-05")).toThrow("CHECK constraint failed");
    addChore(db, "weekdays", 3, 1, "2026-10-05");
    expect(choreCount(db)).toBe(2);
    db.close();
  });
});

describe("migration to version 5", () => {
  test("backs up version 4, then adds chore.private and the skip table, keeping every row", () => {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    choresBackToV5(raw);
    raw.run("INSERT INTO member VALUES (2, 'Mom', 'mom', '#F4C6D3', '🌸', 'vi', 1, 'member', NULL)");
    raw.run("INSERT INTO mute (memberId, choreId) VALUES (2, 1)");
    raw.run("INSERT INTO mark VALUES ('2026-09-27', 1, 2, ?)", [vn("2026-09-27", "07:10")]);
    raw.run("DROP TABLE skip");
    raw.run("ALTER TABLE chore DROP COLUMN private");
    raw.run("DROP TABLE IF EXISTS invite_request");
    raw.run("PRAGMA user_version = 4");
    const tables = ["chore", "slot", "mark", "mute", "slotDay"];
    const before = Object.fromEntries(tables.map((table) => [table, raw.query(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });

    openDb(dir).close();
    inspect(dir, (db) => {
      expect(userVersion(db)).toBe(11);
      for (const table of tables) {
        const rows = db.query(`SELECT * FROM ${table} ORDER BY rowid`).all();
        expect(rows).toEqual(table === "chore" ? before[table]!.map((row) => {
          const { monthDay: _monthDay, ...v4 } = row as Record<string, unknown>;
          return { ...v4, everyUnit: null, fromLastDone: 0, monthDays: null, allDay: 0, private: 0, familyId: 1 };
        }) : before[table]!.map((row) => table === "slotDay" ? { ...row as object, allDay: 0 } : row));
      }
      expect(db.query("SELECT count(*) AS n FROM skip").get()).toEqual({ n: 0 });
      db.run("INSERT INTO chore (name, emoji, scheduleKind, createdAt) VALUES ('B', '🪴', 'daily', 1)");
      expect(db.query("SELECT private FROM chore WHERE name = 'B'").get()).toEqual({ private: 0 });
      expect(() => db.run("UPDATE chore SET private = 2")).toThrow("CHECK constraint failed");
    });
    const backups = readdirSync(join(dir, "backups")).sort(byVersion);
    expect(backups).toHaveLength(7);
    expect(backups[0]).toMatch(/^toggle-pre-v5-\d+\.sqlite$/);
    const backup = new Database(join(dir, "backups", backups[0]!), { readonly: true });
    try {
      expect(userVersion(backup)).toBe(4);
      expect(backup.query("SELECT * FROM mark ORDER BY rowid").all()).toEqual(before.mark!);
    } finally { backup.close(); }
    openDb(dir).close();
    expect(readdirSync(join(dir, "backups")).sort(byVersion)).toEqual(backups);
  });
});

describe("migration to version 6", () => {
  /** A version-5 file with daily, weekday, every-3-days and monthly-15th chores, their slots, marks, a mute and a skip. */
  function versionFiveFile(): string {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    choresBackToV5(raw);
    raw.run("INSERT INTO member VALUES (2, 'Mom', 'mom', '#F4C6D3', '🌸', 'vi', 1, 'member', NULL)");
    raw.run("INSERT INTO chore (id, name, emoji, scheduleKind, weekdays, createdAt, createdBy) VALUES (2, 'B', '🪴', 'weekdays', 32, 1, 2)");
    raw.run("INSERT INTO chore (id, name, emoji, note, scheduleKind, everyN, anchorDate, paused, createdAt, private, createdBy) VALUES (3, 'C', '🛏️', 'n', 'everyNDays', 3, '2026-09-26', 1, 1, 1, 2)");
    raw.run("INSERT INTO chore (id, name, emoji, scheduleKind, monthDay, createdAt) VALUES (4, 'D', '💧', 'monthly', 15, 1)");
    raw.run("INSERT INTO slot (id, choreId, time) VALUES (20, 2, '08:00'), (21, 3, '09:00'), (22, 4, '10:00')");
    raw.run("INSERT INTO mark VALUES ('2026-09-26', 20, 2, ?)", [vn("2026-09-26", "08:10")]);
    raw.run("INSERT INTO mute (memberId, choreId) VALUES (2, 4)");
    raw.run("INSERT INTO skip (choreId, date, memberId, skippedAt) VALUES (3, '2026-09-26', 2, ?)", [vn("2026-09-26", "09:30")]);
    raw.run("DROP TABLE IF EXISTS invite_request");
    raw.run("PRAGMA user_version = 5");
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });
    return dir;
  }

  test("a row pointing at a missing row stops the upgrade before any backup", () => {
    const dir = versionFiveFile();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("INSERT INTO mute (memberId, choreId) VALUES (2, 99)");
    raw.close();
    expect(() => openDb(dir)).toThrow("Migration to v6 stopped: a row points at a missing row");
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  test("rebuilds the chore table for the new schedules after a backup, keeping every row", () => {
    const dir = versionFiveFile();
    const kept = ["slot", "mark", "mute", "skip", "slotDay"];
    const choreFields = "id, name, emoji, note, paused, pausedUntil, deletedAt, createdAt, createdBy, private";
    const before = inspect(dir, (db) => Object.fromEntries([...kept, "chore"].map((table) => [
      table,
      db.query(`SELECT ${table === "chore" ? choreFields : "*"} FROM ${table} ORDER BY rowid`).all(),
    ])));

    const db = openDb(dir);
    try {
      expect(userVersion(db)).toBe(11);
      for (const table of kept) {
        const rows = before[table]!.map((row) => table === "slotDay" ? { ...row as object, allDay: 0 } : row);
        expect(db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()).toEqual(rows);
      }
      expect(db.query(`SELECT ${choreFields} FROM chore ORDER BY rowid`).all()).toEqual(before.chore!);
      const rows = db.query<ChoreRow & { allDay: number }, []>("SELECT * FROM chore ORDER BY id").all();
      expect(rows.map(scheduleFromRow)).toEqual([
        { kind: "daily" },
        { kind: "weekdays", weekdays: [6] },
        { kind: "everyN", n: 3, unit: "day", anchorDate: "2026-09-26", fromLastDone: false },
        { kind: "monthly", monthDays: [15] },
      ]);
      expect(rows.map(({ monthDays, allDay }) => [monthDays, allDay])).toEqual([[null, 0], [null, 0], [null, 0], [16384, 0]]);
      expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(() => db.run("INSERT INTO slot (choreId, time) VALUES (99, '07:00')")).toThrow("FOREIGN KEY constraint failed");
      expect(() => db.run("UPDATE chore SET fromLastDone = 1 WHERE id = 1")).toThrow("CHECK constraint failed");
      expect(() => db.run("UPDATE chore SET everyUnit = NULL WHERE id = 3")).toThrow("CHECK constraint failed");
      expect(() => db.run("UPDATE chore SET monthDays = 0 WHERE id = 4")).toThrow("CHECK constraint failed");
    } finally {
      db.close();
    }

    const backups = readdirSync(join(dir, "backups")).sort(byVersion);
    expect(backups).toHaveLength(6);
    expect(backups[0]).toMatch(/^toggle-pre-v6-\d+\.sqlite$/);
    const backup = new Database(join(dir, "backups", backups[0]!), { readonly: true });
    try {
      expect(userVersion(backup)).toBe(5);
      expect(backup.query("SELECT monthDay FROM chore WHERE id = 4").get()).toEqual({ monthDay: 15 });
    } finally { backup.close(); }
    openDb(dir).close();
    expect(readdirSync(join(dir, "backups")).sort(byVersion)).toEqual(backups);
  });
});

describe("migration to version 7", () => {
  /** A version-6 file: owner Papa and Mom, the dog chore, a mark, a device, a mute and a skip. */
  function versionSixFile(): string {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    backToV6(raw);
    raw.run("INSERT INTO member VALUES (2, 'Mom', 'mom', '#F4C6D3', '🌸', 'vi', 1, 'member', NULL)");
    raw.run("INSERT INTO device (id, memberId, deviceKey, createdAt) VALUES (5, 2, 'dk-mom', 1)");
    raw.run("INSERT INTO mark VALUES ('2026-09-27', 1, 2, ?)", [vn("2026-09-27", "07:10")]);
    raw.run("INSERT INTO mute (memberId, choreId) VALUES (2, 1)");
    raw.run("INSERT INTO skip (choreId, date, memberId, skippedAt) VALUES (1, '2026-09-26', 2, 5)");
    raw.run("DROP TABLE IF EXISTS invite_request");
    raw.run("PRAGMA user_version = 6");
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });
    return dir;
  }

  test("a row pointing at a missing row stops the upgrade before any backup", () => {
    const dir = versionSixFile();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("INSERT INTO mute (memberId, choreId) VALUES (9, 1)");
    raw.close();
    expect(() => openDb(dir)).toThrow("Migration to v7 stopped: a row points at a missing row");
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  test("puts every member and chore in family 1, named My family, after a backup, keeping ids", () => {
    const dir = versionSixFile();
    const kept = ["device", "slot", "mark", "mute", "skip", "slotDay"];
    const before = inspect(dir, (db) => Object.fromEntries([...kept, "member", "chore", "family"].map((table) => [
      table,
      db.query(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[],
    ])));
    expect(before.member!.map(({ id }) => id)).toEqual([1, 2]);
    expect(before.family![0]!.ownerMemberId).toBe(1);

    const db = openDb(dir);
    try {
      expect(userVersion(db)).toBe(11);
      for (const table of kept) expect(db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()).toEqual(before[table]!);
      expect(db.query("SELECT * FROM member ORDER BY rowid").all()).toEqual(before.member!.map((row) => ({ ...row, familyId: 1 })));
      expect(db.query("SELECT * FROM chore ORDER BY rowid").all()).toEqual(before.chore!.map((row) => ({ ...row, familyId: 1 })));
      expect(db.query("SELECT * FROM family").all()).toEqual([{ ...before.family![0], name: "My family", timeZone: "Asia/Ho_Chi_Minh" }]);
      expect(db.query("SELECT count(*) AS n FROM invite").get()).toEqual({ n: 0 });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(db.query("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      expect(() => db.run("INSERT INTO member (name, nameKey, color, emoji, language, createdAt, familyId) VALUES ('X', 'x', '#F4C6D3', '🌸', 'vi', 1, 9)"))
        .toThrow("FOREIGN KEY constraint failed");
      expect(() => db.run("UPDATE family SET name = ''")).toThrow("CHECK constraint failed");
    } finally {
      db.close();
    }

    const backups = readdirSync(join(dir, "backups")).sort(byVersion);
    expect(backups).toHaveLength(5);
    expect(backups[0]).toMatch(/^toggle-pre-v7-\d+\.sqlite$/);
    const backup = new Database(join(dir, "backups", backups[0]!), { readonly: true });
    try {
      expect(userVersion(backup)).toBe(6);
      expect(backup.query("SELECT * FROM member ORDER BY rowid").all()).toEqual(before.member!);
    } finally { backup.close(); }
    openDb(dir).close();
    expect(readdirSync(join(dir, "backups")).sort(byVersion)).toEqual(backups);
  });

  test("a second family may reuse a name; one family may not hold it twice", () => {
    const db = openDb(versionSixFile());
    try {
      db.run("INSERT INTO family (id, familyKey, vapidPublicKey, vapidPrivateKey, createdAt, name) VALUES (2, 'k2', 'pub', 'priv', 1, 'Nhà Lan')");
      const mom = { name: "Mom", color: "#F4C6D3", emoji: "🌸", language: "vi" as const, createdAt: 1 };
      const other = insertMember(db, { ...mom, familyId: 2 });
      expect(other.ok && other.member.id).toBe(3);
      expect(insertMember(db, { ...mom, familyId: 1 })).toEqual({ ok: false, reason: "NAME_TAKEN" });
      expect(() => db.run("INSERT INTO member (name, nameKey, color, emoji, language, createdAt, familyId) VALUES ('Mom', 'mom', '#F4C6D3', '🌸', 'vi', 1, 2)"))
        .toThrow("UNIQUE constraint failed: member.familyId, member.nameKey");
      expect(() => db.run("INSERT INTO family (id, familyKey, vapidPublicKey, vapidPrivateKey, createdAt, name) VALUES (3, 'k2', 'pub', 'priv', 1, 'Copy')"))
        .toThrow("UNIQUE constraint failed: family.familyKey");
    } finally {
      db.close();
    }
  });
});

describe("data newer than the code", () => {
  test("refuses to open, and changes nothing", () => {
    const dir = dataDirectory();
    openDb(dir).close();
    inspect(dir, (db) => db.run("PRAGMA user_version = 99"));
    expect(() => openDb(dir)).toThrow("Data is version 99, newer than this code knows");
    inspect(dir, (db) => expect(userVersion(db)).toBe(99));
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });
});

describe("migration to version 8", () => {
  test("pauses private chores of members already removed, after a backup", () => {
    const dir = versionOneFile();
    setNowOverride(vn("2026-09-28", "10:00"));
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("INSERT INTO member (id, name, nameKey, color, emoji, language, createdAt, removedAt, familyId) VALUES (3, 'Kid', 'kid', '#F4C6D3', '🌸', 'vi', 1, 5, 1)");
    const copy = (id: number, createdBy: number, isPrivate: number, paused: number, pausedUntil: string | null) => raw.run(`
      INSERT INTO chore (id, name, emoji, note, scheduleKind, weekdays, everyN, everyUnit, anchorDate, fromLastDone, monthDays,
        paused, pausedUntil, deletedAt, createdAt, createdBy, private, allDay, familyId)
      SELECT ?, name, emoji, note, scheduleKind, weekdays, everyN, everyUnit, anchorDate, fromLastDone, monthDays,
        ?, ?, deletedAt, createdAt, ?, ?, allDay, familyId FROM chore WHERE id = 1
    `, [id, paused, pausedUntil, createdBy, isPrivate]);
    copy(10, 3, 1, 0, null);
    copy(11, 3, 1, 1, "2026-10-05");
    copy(12, 3, 0, 0, null);
    copy(13, 1, 1, 0, null);
    raw.run("DROP TABLE IF EXISTS invite_request");
    // A file from before v11 has no family zone.
    raw.run("ALTER TABLE family DROP COLUMN timeZone");
    raw.run("PRAGMA user_version = 7");
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });

    const db = openDb(dir);
    try {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT id, paused, pausedUntil FROM chore WHERE id >= 10 ORDER BY id").all()).toEqual([
        { id: 10, paused: 1, pausedUntil: null },
        { id: 11, paused: 1, pausedUntil: null },
        { id: 12, paused: 0, pausedUntil: null },
        { id: 13, paused: 0, pausedUntil: null },
      ]);
    } finally {
      db.close();
    }
    const backups = readdirSync(join(dir, "backups")).sort(byVersion);
    expect(backups).toHaveLength(4);
    expect(backups[0]).toMatch(/^toggle-pre-v8-\d+\.sqlite$/);
    expect(backups[1]).toMatch(/^toggle-pre-v9-\d+\.sqlite$/);
    expect(backups[2]).toMatch(/^toggle-pre-v10-\d+\.sqlite$/);
    expect(backups[3]).toMatch(/^toggle-pre-v11-\d+\.sqlite$/);
  });
});

describe("migration to version 9", () => {
  test("adds an empty invite request list, after a backup", () => {
    const dir = versionOneFile();
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("DROP TABLE invite_request");
    raw.run("DROP TABLE IF EXISTS invite_request");
    // A file from before v11 has no family zone.
    raw.run("ALTER TABLE family DROP COLUMN timeZone");
    raw.run("PRAGMA user_version = 8");
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });

    const db = openDb(dir);
    try {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT * FROM invite_request").all()).toEqual([]);
    } finally {
      db.close();
    }
    const backups = readdirSync(join(dir, "backups"));
    expect(backups).toHaveLength(3);
    expect(backups.sort(byVersion)[0]).toMatch(/^toggle-pre-v9-\d+\.sqlite$/);
    expect(backups[1]).toMatch(/^toggle-pre-v10-\d+\.sqlite$/);
    expect(backups[2]).toMatch(/^toggle-pre-v11-\d+\.sqlite$/);
  });
});

describe("migration to version 10", () => {
  test("keeps waiting invite requests, and adds the sent marks, after a backup", () => {
    const dir = versionOneFile();
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("DROP TABLE invite_request");
    raw.run("CREATE TABLE invite_request (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, createdAt INTEGER NOT NULL)");
    raw.run("INSERT INTO invite_request (name, email, createdAt) VALUES ('Lan', 'lan@example.com', 5)");
    // A file from before v11 has no family zone.
    raw.run("ALTER TABLE family DROP COLUMN timeZone");
    raw.run("PRAGMA user_version = 9");
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });

    const db = openDb(dir);
    try {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT * FROM invite_request").all()).toEqual([
        { id: 1, name: "Lan", email: "lan@example.com", createdAt: 5, sentAt: null, sentAuto: 0 },
      ]);
      expect(listInviteRequests(db)).toEqual([{ id: 1, name: "Lan", email: "lan@example.com", createdAt: 5 }]);
    } finally {
      db.close();
    }
    const backups = readdirSync(join(dir, "backups")).sort(byVersion);
    expect(backups).toHaveLength(2);
    expect(backups[0]).toMatch(/^toggle-pre-v10-\d+\.sqlite$/);
    expect(backups[1]).toMatch(/^toggle-pre-v11-\d+\.sqlite$/);
  });
});

describe("migration to version 11", () => {
  test("gives every existing family Asia/Ho_Chi_Minh after a backup, and changes no other row", () => {
    const dir = versionOneFile();
    openDb(dir).close();
    const raw = new Database(join(dir, "toggle.sqlite"));
    raw.run("ALTER TABLE family DROP COLUMN timeZone");
    raw.run("INSERT INTO family (familyKey, vapidPublicKey, vapidPrivateKey, createdAt, name) VALUES ('k2', 'pub', 'priv', 1, 'Nhà Lan')");
    raw.run("PRAGMA user_version = 10");
    const tables = ["family", "member", "chore", "slot", "mark", "slotDay", "skip", "mute", "device", "invite", "invite_request"];
    const before = Object.fromEntries(tables.map((table) => [table, raw.query(`SELECT * FROM ${table} ORDER BY rowid`).all()]));
    raw.close();
    rmSync(join(dir, "backups"), { recursive: true });

    const db = openDb(dir);
    try {
      expect(userVersion(db)).toBe(11);
      expect(db.query("SELECT id, timeZone FROM family ORDER BY id").all()).toEqual([
        { id: 1, timeZone: "Asia/Ho_Chi_Minh" },
        { id: 2, timeZone: "Asia/Ho_Chi_Minh" },
      ]);
      expect(db.query("SELECT * FROM family ORDER BY rowid").all())
        .toEqual(before.family!.map((row) => ({ ...row as object, timeZone: "Asia/Ho_Chi_Minh" })));
      for (const table of tables.slice(1)) expect(db.query(`SELECT * FROM ${table} ORDER BY rowid`).all()).toEqual(before[table]!);
    } finally {
      db.close();
    }
    const backups = readdirSync(join(dir, "backups"));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^toggle-pre-v11-\d+\.sqlite$/);
    openDb(dir).close();
    expect(readdirSync(join(dir, "backups"))).toEqual(backups);
  });
});
