import { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync, rmSync } from "node:fs";
import { join } from "node:path";

import { isEveryDay, type ChoreJson, type Language, type RepeatUnit, type Role, type Schedule } from "./shared/constants";
import { planSlots, type CheckedChoreFields, type SlotPlan } from "./chore-fields";
import { addInterval, compareChores, isDue, isPausedOn, maskToMonthDays, maskToWeekdays, weekdaysToMask } from "./schedule";
import { addDays, daysBetween, localDate, minutesOfDay, now } from "./time";

export type Family = {
  id: number;
  familyKey: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  ownerMemberId: number | null;
  createdAt: number;
  recordedThrough: string | null;
  name: string;
  /** IANA name; the family's days, slot times and alerts follow it. */
  timeZone: string;
};

export type Member = {
  id: number;
  name: string;
  nameKey: string;
  color: string;
  emoji: string;
  language: Language;
  role: Role;
  removedAt: number | null;
  createdAt: number;
  familyId: number;
};

export type Device = {
  id: number;
  memberId: number;
  deviceKey: string;
  pushEndpoint: string | null;
  pushP256dh: string | null;
  pushAuth: string | null;
  createdAt: number;
};

/** A device with its member's family: every route acts inside that family. */
export type CallerDevice = Device & { familyId: number; timeZone: string };

export type Mark = {
  date: string;
  slotId: number;
  memberId: number;
  markedAt: number;
};

/** slotTime is null for an all-day chore. */
export type MarkAlertFacts = { choreId: number; choreName: string; choreEmoji: string; slotTime: string | null };

export type MarkBlock = "SLOT_NOT_FOUND" | "SLOT_REMOVED" | "CHORE_DELETED" | "CHORE_PAUSED" | "NOT_DUE_TODAY" | "SKIPPED";

export type Skip = { date: string; memberId: number; skippedAt: number };

export type ChoreRow = {
  id: number;
  name: string;
  emoji: string;
  note: string | null;
  scheduleKind: Schedule["kind"];
  weekdays: number | null;
  everyN: number | null;
  everyUnit: RepeatUnit | null;
  anchorDate: string | null;
  fromLastDone: 0 | 1;
  /** Bit d-1 set for month day d. */
  monthDays: number | null;
  /** 1 when the chore has no time; it keeps one hidden slot at ALL_DAY_TIME. */
  allDay: 0 | 1;
  paused: 0 | 1;
  pausedUntil: string | null;
  deletedAt: number | null;
  createdAt: number;
  createdBy: number | null;
  private: 0 | 1;
  familyId: number;
};

export type SlotRow = {
  id: number;
  choreId: number;
  time: string;
  removedAt: number | null;
};

export type NewChore = {
  familyId: number;
  name: string;
  emoji: string;
  note: string | null;
  schedule: Schedule;
  createdAt: number;
  /** Who added it; left out only by fixtures seeding chores from before v3. */
  createdBy?: number | null;
  private?: boolean;
};

export function dbPath(dataDir: string): string {
  return join(dataDir, "toggle.sqlite");
}

export function openDb(dataDir: string): Database {
  mkdirSync(dataDir, { recursive: true });
  const db = new Database(dbPath(dataDir), { create: true });

  try {
    db.run("PRAGMA busy_timeout = 5000");
    // Two processes turning a fresh file into WAL can each hold a read lock and
    // wait on the other. SQLite then returns "busy" at once, without the
    // busy_timeout wait. Retrying is the documented way out.
    for (let attempt = 1; ; attempt += 1) {
      try {
        db.run("PRAGMA journal_mode = WAL");
        break;
      } catch (error) {
        if (attempt >= 50 || (error as { code?: string }).code !== "SQLITE_BUSY") throw error;
        Bun.sleepSync(10 * attempt);
      }
    }
    db.run("PRAGMA foreign_keys = ON");
    // Older code on newer data would misread it, so stop before any write.
    if (userVersion(db) > LATEST_VERSION) {
      throw new Error(`Data is version ${userVersion(db)}, newer than this code knows (v${LATEST_VERSION})`);
    }
    db.run(`
      CREATE TABLE IF NOT EXISTS family (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        familyKey TEXT NOT NULL,
        vapidPublicKey TEXT NOT NULL,
        vapidPrivateKey TEXT NOT NULL,
        createdAt INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS member (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        nameKey TEXT NOT NULL UNIQUE,
        color TEXT NOT NULL,
        emoji TEXT NOT NULL,
        language TEXT NOT NULL CHECK (language IN ('en', 'vi')),
        createdAt INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS device (
        id INTEGER PRIMARY KEY,
        memberId INTEGER NOT NULL REFERENCES member(id),
        deviceKey TEXT NOT NULL UNIQUE,
        pushEndpoint TEXT UNIQUE,
        pushP256dh TEXT,
        pushAuth TEXT,
        createdAt INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mark (
        date TEXT NOT NULL,
        slot TEXT NOT NULL CHECK (slot IN ('morning', 'evening')),
        memberId INTEGER NOT NULL REFERENCES member(id),
        markedAt INTEGER NOT NULL,
        PRIMARY KEY (date, slot)
      );
    `);
    migrate(db, dataDir);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const userVersion = (db: Database) =>
  db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;

function backupBeforeMigrate(db: Database, dataDir: string, version: number): void {
  const backupsDir = join(dataDir, "backups");
  mkdirSync(backupsDir, { recursive: true });
  // Claim the name atomically; VACUUM INTO accepts an empty file.
  // Two processes starting in the same ms would otherwise collide.
  let path = "";
  for (let ms = Date.now(); ; ms += 1) {
    path = join(backupsDir, `toggle-pre-v${version}-${ms}.sqlite`);
    try {
      closeSync(openSync(path, "wx"));
      break;
    } catch (error) {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
    }
  }
  try {
    db.run(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  }
}

function checkOwnerExists(db: Database): void {
  if (!db.query("SELECT 1 FROM member WHERE id = 1").get() && db.query("SELECT 1 FROM member LIMIT 1").get()) {
    throw new Error("Migration to v1 stopped: members exist but member 1 does not");
  }
}

const MIGRATIONS = [migrateToV1, migrateToV2, migrateToV3, migrateToV4, migrateToV5, migrateToV6, migrateToV7, migrateToV8, migrateToV9, migrateToV10, migrateToV11];
/** Every family started before v11 ran on this zone. */
const OLD_FAMILIES_ZONE = "Asia/Ho_Chi_Minh";
// One place for the newest version, so a new step can't leave the "newer data" check behind.
const LATEST_VERSION = MIGRATIONS.length;

export function migrate(db: Database, dataDir: string): void {
  for (const step of MIGRATIONS) step(db, dataDir);
}

function backupOrThrow(db: Database, dataDir: string, version: number): void {
  try {
    backupBeforeMigrate(db, dataDir, version);
  } catch (error) {
    throw new Error(`Backup before migration to v${version} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function migrateToV1(db: Database, dataDir: string): void {
  if (userVersion(db) >= 1) return;
  const hasFamily = () => db.query("SELECT 1 FROM family WHERE id = 1").get() !== null;
  // Checked before the backup too, so a broken file adds no backup per restart.
  checkOwnerExists(db);
  if (hasFamily()) backupOrThrow(db, dataDir, 1);

  db.transaction(() => {
    if (userVersion(db) >= 1) return;

    db.run(`
      ALTER TABLE member ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('manager', 'member'));
      ALTER TABLE member ADD COLUMN removedAt INTEGER;
      ALTER TABLE family ADD COLUMN ownerMemberId INTEGER REFERENCES member(id);

      CREATE TABLE chore (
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
        CHECK ((scheduleKind = 'weekdays') = (weekdays IS NOT NULL)),
        CHECK ((scheduleKind = 'everyNDays') = (everyN IS NOT NULL)),
        CHECK ((scheduleKind = 'everyNDays') = (anchorDate IS NOT NULL)),
        CHECK ((scheduleKind = 'monthly') = (monthDay IS NOT NULL))
      );

      CREATE TABLE slot (
        id INTEGER PRIMARY KEY,
        choreId INTEGER NOT NULL REFERENCES chore(id),
        time TEXT NOT NULL CHECK (time GLOB '[0-2][0-9]:[0-5][0-9]' AND time <= '23:59'),
        removedAt INTEGER
      );
      CREATE UNIQUE INDEX slot_live_time ON slot(choreId, time) WHERE removedAt IS NULL;
    `);

    let morning: number | null = null;
    let evening: number | null = null;
    if (hasFamily()) {
      const choreId = Number(db.query(`
        INSERT INTO chore (name, emoji, note, scheduleKind, createdAt)
        VALUES ('Cho chó ăn', '🐕', NULL, 'daily', ?)
      `).run(Date.now()).lastInsertRowid);
      const addSlot = db.query("INSERT INTO slot (choreId, time) VALUES (?, ?)");
      morning = Number(addSlot.run(choreId, "07:00").lastInsertRowid);
      evening = Number(addSlot.run(choreId, "19:00").lastInsertRowid);
    }

    db.run(`
      CREATE TABLE mark_v1 (
        date TEXT NOT NULL,
        slotId INTEGER NOT NULL REFERENCES slot(id),
        memberId INTEGER NOT NULL REFERENCES member(id),
        markedAt INTEGER NOT NULL,
        PRIMARY KEY (date, slotId)
      )
    `);
    db.query(`
      INSERT INTO mark_v1 (date, slotId, memberId, markedAt)
      SELECT date, CASE slot WHEN 'morning' THEN ?1 WHEN 'evening' THEN ?2 END, memberId, markedAt
      FROM mark
    `).run(morning, evening);
    db.run("DROP TABLE mark");
    db.run("ALTER TABLE mark_v1 RENAME TO mark");

    checkOwnerExists(db);
    if (db.query("SELECT 1 FROM member WHERE id = 1").get()) {
      db.run("UPDATE member SET role = 'manager' WHERE id = 1");
      db.run("UPDATE family SET ownerMemberId = 1 WHERE id = 1");
    }

    db.run("PRAGMA user_version = 1");
  }).immediate();
}

function migrateToV2(db: Database, dataDir: string): void {
  if (userVersion(db) >= 2) return;
  const family = () => db.query<{ createdAt: number }, []>("SELECT createdAt FROM family WHERE id = 1").get();
  if (family()) backupOrThrow(db, dataDir, 2);

  db.transaction(() => {
    if (userVersion(db) >= 2) return;

    db.run(`
      CREATE TABLE mute (
        memberId INTEGER NOT NULL REFERENCES member(id),
        choreId INTEGER NOT NULL REFERENCES chore(id),
        PRIMARY KEY (memberId, choreId)
      );

      CREATE TABLE slotDay (
        date TEXT NOT NULL,
        slotId INTEGER NOT NULL REFERENCES slot(id),
        time TEXT NOT NULL,
        paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
        reminder TEXT CHECK (reminder IN ('sent', 'skipped')),
        late TEXT CHECK (late IN ('sent', 'skipped')),
        PRIMARY KEY (date, slotId)
      );

      ALTER TABLE family ADD COLUMN recordedThrough TEXT;
    `);

    const createdAt = family()?.createdAt;
    if (createdAt !== undefined) {
      const start = localDate(createdAt, OLD_FAMILIES_ZONE);
      const yesterday = localDate(now() - 86_400_000, OLD_FAMILIES_ZONE);
      const slots = db.query<ChoreRow & { slotId: number; time: string; removedAt: number | null }, []>(`
        SELECT chore.*, slot.id AS slotId, slot.time, slot.removedAt FROM slot JOIN chore ON chore.id = slot.choreId
      `).all();
      const insert = db.query(`
        INSERT OR IGNORE INTO slotDay (date, slotId, time, paused, reminder, late) VALUES (?, ?, ?, 0, 'skipped', 'skipped')
      `);
      for (let date = start; date <= yesterday; date = addDays(date, 1)) {
        for (const slot of slots) {
          const live = localDate(slot.createdAt, OLD_FAMILIES_ZONE) <= date
            && (slot.deletedAt === null || localDate(slot.deletedAt, OLD_FAMILIES_ZONE) > date)
            && (slot.removedAt === null || localDate(slot.removedAt, OLD_FAMILIES_ZONE) > date);
          if (live && isDue(scheduleBeforeV6(slot), date)) insert.run(date, slot.slotId, slot.time);
        }
      }
      // A marked slot always keeps its date, whatever the rules above say.
      keepMarkedRows(db, start, yesterday);
      if (start <= yesterday) db.query("UPDATE family SET recordedThrough = ? WHERE id = 1").run(yesterday);
    }

    db.run("PRAGMA user_version = 2");
  }).immediate();
}

function migrateToV3(db: Database, dataDir: string): void {
  if (userVersion(db) >= 3) return;
  if (db.query("SELECT 1 FROM family WHERE id = 1").get()) backupOrThrow(db, dataDir, 3);

  db.transaction(() => {
    if (userVersion(db) >= 3) return;
    // Who added the chore; null for chores from before v3, which only managers manage.
    db.run("ALTER TABLE chore ADD COLUMN createdBy INTEGER");
    db.run("PRAGMA user_version = 3");
  }).immediate();
}

function migrateToV4(db: Database, dataDir: string): void {
  if (userVersion(db) >= 4) return;
  if (db.query("SELECT 1 FROM family WHERE id = 1").get()) backupOrThrow(db, dataDir, 4);

  db.transaction(() => {
    if (userVersion(db) >= 4) return;
    db.run("ALTER TABLE slotDay ADD COLUMN overdueSentOn TEXT");
    // 1 when the slot turned due after its time that day: it could not be done on time, so it is never late.
    db.run("ALTER TABLE slotDay ADD COLUMN lateStart INTEGER NOT NULL DEFAULT 0 CHECK (lateStart IN (0, 1))");
    db.run("PRAGMA user_version = 4");
  }).immediate();
}

function migrateToV5(db: Database, dataDir: string): void {
  if (userVersion(db) >= 5) return;
  if (db.query("SELECT 1 FROM family WHERE id = 1").get()) backupOrThrow(db, dataDir, 5);

  db.transaction(() => {
    if (userVersion(db) >= 5) return;
    // 1 when only its creator may see the chore and hear its alerts.
    db.run("ALTER TABLE chore ADD COLUMN private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1))");
    // One turn (due day) of a chore that a member skipped for the whole family.
    db.run(`
      CREATE TABLE skip (
        choreId INTEGER NOT NULL REFERENCES chore(id),
        date TEXT NOT NULL,
        memberId INTEGER NOT NULL REFERENCES member(id),
        skippedAt INTEGER NOT NULL,
        PRIMARY KEY (choreId, date)
      )
    `);
    db.run("PRAGMA user_version = 5");
  }).immediate();
}

function migrateToV6(db: Database, dataDir: string): void {
  if (userVersion(db) >= 6) return;
  // Checked before the backup too, so a broken file adds no backup per restart.
  checkForeignKeys(db, 6);
  if (db.query("SELECT 1 FROM family WHERE id = 1").get()) backupOrThrow(db, dataDir, 6);

  // The old CHECK rules block the new schedules, so the chore table is rebuilt.
  // Foreign keys go off for the swap; this pragma does nothing inside a transaction.
  db.run("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      if (userVersion(db) >= 6) return;
      db.run(`
        CREATE TABLE chore_v6 (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL CHECK (length(name) > 0),
          emoji TEXT NOT NULL,
          note TEXT,
          scheduleKind TEXT NOT NULL CHECK (scheduleKind IN ('daily', 'weekdays', 'everyN', 'monthly')),
          weekdays INTEGER CHECK (weekdays BETWEEN 1 AND 127),
          everyN INTEGER CHECK (everyN >= 1),
          everyUnit TEXT CHECK (everyUnit IN ('day', 'week', 'month')),
          anchorDate TEXT,
          fromLastDone INTEGER NOT NULL DEFAULT 0 CHECK (fromLastDone IN (0, 1)),
          monthDays INTEGER CHECK (monthDays BETWEEN 1 AND 2147483647),
          allDay INTEGER NOT NULL DEFAULT 0 CHECK (allDay IN (0, 1)),
          paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
          pausedUntil TEXT CHECK (pausedUntil IS NULL OR paused = 1),
          deletedAt INTEGER,
          createdAt INTEGER NOT NULL,
          createdBy INTEGER,
          private INTEGER NOT NULL DEFAULT 0 CHECK (private IN (0, 1)),
          CHECK ((scheduleKind = 'weekdays') = (weekdays IS NOT NULL)),
          CHECK ((scheduleKind = 'everyN') = (everyN IS NOT NULL)),
          CHECK ((scheduleKind = 'everyN') = (everyUnit IS NOT NULL)),
          CHECK ((scheduleKind = 'everyN') = (anchorDate IS NOT NULL)),
          CHECK ((scheduleKind = 'monthly') = (monthDays IS NOT NULL)),
          CHECK (fromLastDone = 0 OR scheduleKind = 'everyN')
        )
      `);
      db.run(`
        INSERT INTO chore_v6 (id, name, emoji, note, scheduleKind, weekdays, everyN, everyUnit, anchorDate, monthDays,
          paused, pausedUntil, deletedAt, createdAt, createdBy, private)
        SELECT id, name, emoji, note,
          CASE scheduleKind WHEN 'everyNDays' THEN 'everyN' ELSE scheduleKind END,
          weekdays, everyN,
          CASE scheduleKind WHEN 'everyNDays' THEN 'day' END,
          anchorDate,
          CASE WHEN monthDay IS NOT NULL THEN 1 << (monthDay - 1) END,
          paused, pausedUntil, deletedAt, createdAt, createdBy, private
        FROM chore
      `);
      db.run("DROP TABLE chore");
      db.run("ALTER TABLE chore_v6 RENAME TO chore");
      checkForeignKeys(db, 6);
      // Each day keeps whether it was all day, so History stays true when the chore changes.
      db.run("ALTER TABLE slotDay ADD COLUMN allDay INTEGER NOT NULL DEFAULT 0 CHECK (allDay IN (0, 1))");
      db.run("PRAGMA user_version = 6");
    }).immediate();
  } finally {
    db.run("PRAGMA foreign_keys = ON");
  }
}

/** The name of a family nobody has named: the first family of an old file, or setup with no name given. */
export const DEFAULT_FAMILY_NAME = "My family";

function migrateToV7(db: Database, dataDir: string): void {
  if (userVersion(db) >= 7) return;
  // Checked before the backup too, so a broken file adds no backup per restart.
  checkForeignKeys(db, 7);
  if (db.query("SELECT 1 FROM family WHERE id = 1").get()) backupOrThrow(db, dataDir, 7);

  // Several families: family loses its one-row rule and gains a name; members and chores gain a family.
  // Foreign keys go off for the swap; this pragma does nothing inside a transaction.
  db.run("PRAGMA foreign_keys = OFF");
  try {
    db.transaction(() => {
      if (userVersion(db) >= 7) return;
      db.run(`
        CREATE TABLE family_v7 (
          id INTEGER PRIMARY KEY,
          familyKey TEXT NOT NULL UNIQUE,
          vapidPublicKey TEXT NOT NULL,
          vapidPrivateKey TEXT NOT NULL,
          createdAt INTEGER NOT NULL,
          ownerMemberId INTEGER REFERENCES member(id),
          recordedThrough TEXT,
          name TEXT NOT NULL CHECK (length(name) > 0)
        )
      `);
      db.query(`
        INSERT INTO family_v7 (id, familyKey, vapidPublicKey, vapidPrivateKey, createdAt, ownerMemberId, recordedThrough, name)
        SELECT id, familyKey, vapidPublicKey, vapidPrivateKey, createdAt, ownerMemberId, recordedThrough, ? FROM family
      `).run(DEFAULT_FAMILY_NAME);
      db.run("DROP TABLE family");
      db.run("ALTER TABLE family_v7 RENAME TO family");
      // Ids stay, so devices, marks, mutes, skips and the owner keep pointing at the same people.
      db.run(`
        CREATE TABLE member_v7 (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          nameKey TEXT NOT NULL,
          color TEXT NOT NULL,
          emoji TEXT NOT NULL,
          language TEXT NOT NULL CHECK (language IN ('en', 'vi')),
          createdAt INTEGER NOT NULL,
          role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('manager', 'member')),
          removedAt INTEGER,
          familyId INTEGER NOT NULL REFERENCES family(id),
          UNIQUE (familyId, nameKey)
        )
      `);
      db.run(`
        INSERT INTO member_v7 (id, name, nameKey, color, emoji, language, createdAt, role, removedAt, familyId)
        SELECT id, name, nameKey, color, emoji, language, createdAt, role, removedAt, 1 FROM member
      `);
      db.run("DROP TABLE member");
      db.run("ALTER TABLE member_v7 RENAME TO member");
      db.run("ALTER TABLE chore ADD COLUMN familyId INTEGER REFERENCES family(id)");
      db.run("UPDATE chore SET familyId = 1");
      // A one-time link that starts a new family; usedAt and familyId are set by the one use.
      db.run(`
        CREATE TABLE invite (
          code TEXT PRIMARY KEY,
          createdBy INTEGER NOT NULL REFERENCES member(id),
          createdAt INTEGER NOT NULL,
          usedAt INTEGER,
          familyId INTEGER REFERENCES family(id)
        )
      `);
      checkForeignKeys(db, 7);
      db.run("PRAGMA user_version = 7");
    }).immediate();
  } finally {
    db.run("PRAGMA foreign_keys = ON");
  }
}

function migrateToV8(db: Database, dataDir: string): void {
  if (userVersion(db) >= 8) return;
  if (db.query("SELECT 1 FROM family LIMIT 1").get()) backupOrThrow(db, dataDir, 8);
  db.transaction(() => {
    if (userVersion(db) >= 8) return;
    // Members removed before v8 kept their private chores running, unseen.
    pauseRemovedPrivateChores(db);
    db.run("PRAGMA user_version = 8");
  }).immediate();
}

function migrateToV9(db: Database, dataDir: string): void {
  if (userVersion(db) >= 9) return;
  if (db.query("SELECT 1 FROM family LIMIT 1").get()) backupOrThrow(db, dataDir, 9);
  db.transaction(() => {
    if (userVersion(db) >= 9) return;
    db.run(`
      CREATE TABLE IF NOT EXISTS invite_request (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        createdAt INTEGER NOT NULL
      )
    `);
    db.run("PRAGMA user_version = 9");
  }).immediate();
}

function migrateToV10(db: Database, dataDir: string): void {
  if (userVersion(db) >= 10) return;
  if (db.query("SELECT 1 FROM family LIMIT 1").get()) backupOrThrow(db, dataDir, 10);
  db.transaction(() => {
    if (userVersion(db) >= 10) return;
    // A null sentAt means the request still waits; sentAuto counts toward the first 100 sent by themselves.
    db.run("ALTER TABLE invite_request ADD COLUMN sentAt INTEGER");
    db.run("ALTER TABLE invite_request ADD COLUMN sentAuto INTEGER NOT NULL DEFAULT 0");
    db.run("PRAGMA user_version = 10");
  }).immediate();
}

function migrateToV11(db: Database, dataDir: string): void {
  if (userVersion(db) >= 11) return;
  if (db.query("SELECT 1 FROM family LIMIT 1").get()) backupOrThrow(db, dataDir, 11);
  db.transaction(() => {
    if (userVersion(db) >= 11) return;
    // No usable default: every new family names its zone.
    db.run("ALTER TABLE family ADD COLUMN timeZone TEXT NOT NULL DEFAULT ''");
    db.query("UPDATE family SET timeZone = ?").run(OLD_FAMILIES_ZONE);
    db.run("PRAGMA user_version = 11");
  }).immediate();
}

function checkForeignKeys(db: Database, version: number): void {
  if (db.query("PRAGMA foreign_key_check").all().length > 0) {
    throw new Error(`Migration to v${version} stopped: a row points at a missing row`);
  }
}

/** A chore row as versions 1–5 stored it; only the v2 migration reads rows that old. */
function scheduleBeforeV6(row: ChoreRow & { monthDay?: number | null }): Schedule {
  if ((row.scheduleKind as string) === "everyNDays") {
    return { kind: "everyN", n: row.everyN!, unit: "day", anchorDate: row.anchorDate!, fromLastDone: false };
  }
  return row.scheduleKind === "monthly" ? { kind: "monthly", monthDays: [row.monthDay!] } : scheduleFromRow(row);
}

/** The hidden slot time of an all-day chore: its reminder and days-late alert go out then. */
export const ALL_DAY_TIME = "08:00";

/** `HH:MM` as minutes after 00:00. */
export const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Every live slot of the family's chores that are not deleted, with its chore's fields. */
export function liveSlots(db: Database, familyId: number): (ChoreRow & { slotId: number; time: string })[] {
  return db.query<ChoreRow & { slotId: number; time: string }, [number]>(`
    SELECT chore.*, slot.id AS slotId, slot.time FROM slot JOIN chore ON chore.id = slot.choreId
    WHERE slot.removedAt IS NULL AND chore.deletedAt IS NULL AND chore.familyId = ?
  `).all(familyId);
}

/** The time zone of the family a chore belongs to. */
const choreZone = (db: Database, choreId: number) => db.query<{ timeZone: string }, [number]>(
  "SELECT family.timeZone FROM chore JOIN family ON family.id = chore.familyId WHERE chore.id = ?",
).get(choreId)!.timeZone;

type SlotDayRow = { slotId: number; time: string; paused: 0 | 1; reminder: string | null; late: string | null; lateStart: 0 | 1 };

/** The slot's recorded row for a past day, or null when it was not due then. */
function recordedDay(db: Database, date: string, slotId: number): SlotDayRow | null {
  return db.query<SlotDayRow, [string, number]>("SELECT * FROM slotDay WHERE date = ? AND slotId = ?").get(date, slotId);
}

/** Rows for marked slots; with a family, only its slots (the v2 migration runs before chores have families). */
function keepMarkedRows(db: Database, from: string, through: string, familyId?: number): void {
  db.query(`
    INSERT OR IGNORE INTO slotDay (date, slotId, time, paused, reminder, late)
    SELECT mark.date, mark.slotId, slot.time, 0, 'skipped', 'skipped'
    FROM mark JOIN slot ON slot.id = mark.slotId
    WHERE mark.date BETWEEN ? AND ?${familyId === undefined ? "" : " AND slot.choreId IN (SELECT id FROM chore WHERE familyId = ?)"}
  `).run(from, through, ...(familyId === undefined ? [] : [familyId]));
}

/**
 * Moves each count-from-last-done turn once its day is over: n units after the day it was done or
 * skipped, or to today when it was paused or started late. A turn left undone stays, and is late.
 * Runs inside the caller's transaction.
 */
export function advanceFromLastDone(db: Database, family: Pick<Family, "id" | "timeZone">, today: string): void {
  const chores = db.query<ChoreRow, [string, number]>(`
    SELECT * FROM chore WHERE deletedAt IS NULL AND scheduleKind = 'everyN' AND fromLastDone = 1 AND anchorDate < ? AND familyId = ?
  `).all(today, family.id);
  const move = db.query("UPDATE chore SET anchorDate = ? WHERE id = ?");
  const through = recordedThrough(db, family.id);
  for (const chore of chores) {
    const turn = chore.anchorDate!;
    // shortcut: any one mark closes a turn with several times, and undoing it after the turn moved does not move it back; track done per turn if that matters.
    const { at } = db.query<{ at: number | null }, [number, string]>(`
      SELECT MAX(at) AS at FROM (
        SELECT mark.markedAt AS at FROM mark JOIN slot ON slot.id = mark.slotId WHERE slot.choreId = ?1 AND mark.date = ?2
        UNION ALL SELECT skippedAt FROM skip WHERE choreId = ?1 AND date = ?2
      )
    `).get(chore.id, turn)!;
    if (at !== null) {
      const doneOn = localDate(at, family.timeZone);
      if (doneOn < today) move.run(addInterval(doneOn, chore.everyN!, chore.everyUnit!), chore.id);
      continue;
    }
    const missed = db.query(`
      SELECT 1 FROM slotDay JOIN slot ON slot.id = slotDay.slotId
      WHERE slot.choreId = ? AND slotDay.date = ? AND slotDay.paused = 0 AND slotDay.lateStart = 0
    `).get(chore.id, turn);
    // A turn the server never recorded is left for the missed-days fill to record as late.
    if (!missed && through !== null && turn <= through) move.run(today, chore.id);
  }
}

/**
 * Makes today's slotDay rows mirror live chore state. Runs inside the caller's
 * transaction. "write" mode also skips alerts whose time passed before the
 * slot became due (see contract: Recording today).
 */
export function recordToday(db: Database, familyId: number, nowMs: number, mode: "tick" | "write"): void {
  const family = getFamily(db, familyId)!;
  const date = localDate(nowMs, family.timeZone);
  if (family.recordedThrough !== null && date < family.recordedThrough) return;
  advanceFromLastDone(db, family, date);
  const minutes = minutesOfDay(nowMs, family.timeZone);
  const existing = new Map(
    db.query<SlotDayRow, [string, number]>(`
      SELECT slotDay.* FROM slotDay JOIN slot ON slot.id = slotDay.slotId JOIN chore ON chore.id = slot.choreId
      WHERE slotDay.date = ? AND chore.familyId = ?
    `).all(date, familyId).map((row) => [row.slotId, row]),
  );
  const live = liveSlots(db, familyId);
  const upsert = db.query(`
    INSERT INTO slotDay (date, slotId, time, paused, reminder, late, lateStart, allDay) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
    ON CONFLICT (date, slotId) DO UPDATE SET time = ?3, paused = ?4, reminder = ?5, late = ?6, lateStart = ?7, allDay = ?8
  `);
  const due = new Set<number>();

  for (const slot of live) {
    if (!isDue(scheduleFromRow(slot), date)) continue;
    due.add(slot.slotId);
    const paused = isPausedOn(slot.paused === 1, slot.pausedUntil, date) ? 1 : 0;
    const before = existing.get(slot.slotId);
    const timeChanged = before !== undefined && before.time !== slot.time;
    let reminder = before && !timeChanged ? before.reminder : null;
    let late = before && !timeChanged ? before.late : null;
    const t = minutesOf(slot.time);
    const turnedDue = paused === 0 && (!before || before.paused === 1);
    let lateStart = before?.lateStart ?? 0;
    if (mode === "write" && paused === 0 && (turnedDue || timeChanged)) {
      if (minutes >= t) reminder ??= "skipped";
      if (minutes >= t + 60) late ??= "skipped";
      // An all-day turn can still be done on time until midnight.
      if (turnedDue) lateStart = minutes >= t && slot.allDay === 0 ? 1 : 0;
      else if (minutes < t) lateStart = 0; // a time moved later than now can still be done on time
    }
    upsert.run(date, slot.slotId, slot.time, paused, reminder, late, lateStart, slot.allDay);
  }

  // A slot marked today keeps a row even when no longer due; nothing sends for it.
  keepMarkedRows(db, date, date, familyId);

  const drop = db.query("DELETE FROM slotDay WHERE date = ? AND slotId = ?");
  for (const slotId of existing.keys()) {
    if (!due.has(slotId) && !getMark(db, date, slotId)) drop.run(date, slotId);
  }
}

/** The last date, in its own zone, the family's days are recorded through. */
export function recordedThrough(db: Database, familyId: number): string | null {
  return db.query<{ recordedThrough: string | null }, [number]>("SELECT recordedThrough FROM family WHERE id = ?").get(familyId)!.recordedThrough;
}

export function getFamily(db: Database, familyId: number): Family | null {
  return db.query<Family, [number]>("SELECT * FROM family WHERE id = ?").get(familyId);
}

export function getFamilyByKey(db: Database, familyKey: string): Family | null {
  return db.query<Family, [string]>("SELECT * FROM family WHERE familyKey = ?").get(familyKey);
}

/** Creates the first family, once. */
export function createFamily(
  db: Database,
  family: Omit<Family, "id" | "ownerMemberId" | "recordedThrough">,
): void {
  db.query(`
    INSERT OR IGNORE INTO family (id, familyKey, vapidPublicKey, vapidPrivateKey, createdAt, name, timeZone)
    VALUES (1, ?, ?, ?, ?, ?, ?)
  `).run(
    family.familyKey,
    family.vapidPublicKey,
    family.vapidPrivateKey,
    family.createdAt,
    family.name,
    family.timeZone,
  );
}

export function listMembers(db: Database, familyId: number): Member[] {
  return db
    .query<Member, [number]>("SELECT * FROM member WHERE familyId = ? ORDER BY createdAt, id")
    .all(familyId);
}

export function getMember(db: Database, id: number): Member | null {
  return db.query<Member, [number]>("SELECT * FROM member WHERE id = ?").get(id);
}

export type NewMember = Omit<Member, "id" | "nameKey" | "role" | "removedAt">;
type MemberResult =
  | { ok: true; member: Member }
  | { ok: false; reason: "NAME_TAKEN" };

function isUniqueConstraint(error: unknown): boolean {
  return error instanceof Error
    && "code" in error
    && error.code === "SQLITE_CONSTRAINT_UNIQUE";
}

export function insertMember(db: Database, member: NewMember): MemberResult {
  const nameKey = member.name.normalize("NFC").toLowerCase();
  const insert = db.transaction((): MemberResult => {
    const existing = db.query<Member, [number, string]>("SELECT * FROM member WHERE familyId = ? AND nameKey = ?")
      .get(member.familyId, nameKey);
    if (existing) {
      // A removed member who types their old name comes back as themselves.
      const back = existing.removedAt === null ? null : rejoinMember(db, member.familyId, existing.id);
      return back ? { ok: true, member: back } : { ok: false, reason: "NAME_TAKEN" };
    }
    const id = Number(db.query(`
      INSERT INTO member (name, nameKey, color, emoji, language, createdAt, familyId)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(member.name, nameKey, member.color, member.emoji, member.language, member.createdAt, member.familyId).lastInsertRowid);
    // The first joiner of a fresh family becomes its owner and a manager.
    if (db.query("UPDATE family SET ownerMemberId = ? WHERE id = ? AND ownerMemberId IS NULL").run(id, member.familyId).changes > 0) {
      db.query("UPDATE member SET role = 'manager' WHERE id = ?").run(id);
    }
    return { ok: true, member: getMember(db, id)! };
  });
  return insert.immediate();
}

/**
 * Runs `write` in one IMMEDIATE transaction, only while `familyKey` is still
 * a family's key. Null when it is not, so a join racing a link reset fails.
 */
export function inFamily<T>(db: Database, familyKey: string, write: (family: Family) => T): T | null {
  return db.transaction(() => {
    const family = getFamilyByKey(db, familyKey);
    return family ? write(family) : null;
  }).immediate();
}

/** Brings a removed member of this family back as a plain member. Null when the family has no such member. */
export function rejoinMember(db: Database, familyId: number, memberId: number): Member | null {
  db.query("UPDATE member SET removedAt = NULL, role = 'member' WHERE id = ? AND familyId = ? AND removedAt IS NOT NULL")
    .run(memberId, familyId);
  return db.query<Member, [number, number]>("SELECT * FROM member WHERE id = ? AND familyId = ?").get(memberId, familyId);
}

/** Nobody sees a removed member's private chores, so they stop until their owner comes back and resumes them. */
function pauseRemovedPrivateChores(db: Database): void {
  db.run(`
    UPDATE chore SET paused = 1, pausedUntil = NULL
    WHERE private = 1 AND deletedAt IS NULL AND (paused = 0 OR pausedUntil IS NOT NULL)
      AND createdBy IN (SELECT id FROM member WHERE removedAt IS NOT NULL)
  `);
}

const isLiveManager = (db: Database, memberId: number) => db.query(
  "SELECT 1 FROM member WHERE id = ? AND role = 'manager' AND removedAt IS NULL",
).get(memberId) !== null;

/** True when taking the manager role from `targetId` leaves its family no live manager. */
const leavesNoManager = (db: Database, targetId: number) => db.query<{ n: number }, [number]>(`
  SELECT count(*) AS n FROM member WHERE role = 'manager' AND removedAt IS NULL AND id <> ?1
    AND familyId = (SELECT familyId FROM member WHERE id = ?1)
`).get(targetId)!.n === 0;

/** The target member, only when it is in the caller's family. */
const callersMember = (db: Database, callerId: number, targetId: number) => db.query<Member, [number, number]>(
  "SELECT * FROM member WHERE id = ?2 AND familyId = (SELECT familyId FROM member WHERE id = ?1)",
).get(callerId, targetId);

/** Each family's starter: always a manager, never removable. */
const ownsFamily = (db: Database, memberId: number) =>
  db.query("SELECT 1 FROM family WHERE ownerMemberId = ?").get(memberId) !== null;

export function setRole(
  db: Database,
  callerId: number,
  targetId: number,
  role: Role,
):
  | { ok: true; member: Member; changed: boolean }
  | { ok: false; code: "NOT_MANAGER" | "MEMBER_NOT_FOUND" | "OWNER_LOCKED" | "LAST_MANAGER" } {
  // Checks and write share one IMMEDIATE transaction, so two managers acting
  // at once see each other's committed change.
  const change = db.transaction(() => {
    if (!isLiveManager(db, callerId)) return { ok: false as const, code: "NOT_MANAGER" as const };
    const target = callersMember(db, callerId, targetId);
    if (!target || target.removedAt !== null) return { ok: false as const, code: "MEMBER_NOT_FOUND" as const };
    if (role === "member") {
      if (ownsFamily(db, targetId)) return { ok: false as const, code: "OWNER_LOCKED" as const };
      if (target.role === "manager" && leavesNoManager(db, targetId)) {
        return { ok: false as const, code: "LAST_MANAGER" as const };
      }
    }
    db.query("UPDATE member SET role = ? WHERE id = ?").run(role, targetId);
    return { ok: true as const, member: getMember(db, targetId)!, changed: target.role !== role };
  });
  return change.immediate();
}

export function removeMember(
  db: Database,
  callerId: number,
  targetId: number,
  at: number,
):
  | { ok: true }
  | { ok: false; code: "NOT_MANAGER" | "MEMBER_NOT_FOUND" | "OWNER_LOCKED" | "CANNOT_REMOVE_SELF" | "LAST_MANAGER" } {
  const remove = db.transaction(() => {
    if (!isLiveManager(db, callerId)) return { ok: false as const, code: "NOT_MANAGER" as const };
    const target = callersMember(db, callerId, targetId);
    if (!target) return { ok: false as const, code: "MEMBER_NOT_FOUND" as const };
    if (target.removedAt !== null) return { ok: true as const };
    if (targetId === callerId) return { ok: false as const, code: "CANNOT_REMOVE_SELF" as const };
    if (ownsFamily(db, targetId)) return { ok: false as const, code: "OWNER_LOCKED" as const };
    if (target.role === "manager" && leavesNoManager(db, targetId)) {
      return { ok: false as const, code: "LAST_MANAGER" as const };
    }
    leaveFamily(db, targetId, at);
    return { ok: true as const };
  });
  return remove.immediate();
}

/** Takes the member off its family's list, inside the caller's transaction. */
function leaveFamily(db: Database, memberId: number, at: number): void {
  const nowMs = now();
  const { familyId } = db.query<{ familyId: number }, [number]>("SELECT familyId FROM member WHERE id = ?").get(memberId)!;
  recordToday(db, familyId, nowMs, "tick");
  db.query("UPDATE member SET removedAt = ?, role = 'member' WHERE id = ?").run(at, memberId);
  db.query("DELETE FROM device WHERE memberId = ?").run(memberId);
  pauseRemovedPrivateChores(db);
  recordToday(db, familyId, nowMs, "write");
}

/**
 * After a phone moved to another family: its old member leaves the old family
 * once no phone is left, unless it owns that family or is its last manager.
 */
export function leaveIfNoPhone(db: Database, memberId: number, at: number): void {
  const member = getMember(db, memberId);
  if (!member || member.removedAt !== null || ownsFamily(db, memberId)) return;
  if (db.query("SELECT 1 FROM device WHERE memberId = ?").get(memberId)) return;
  if (member.role === "manager" && leavesNoManager(db, memberId)) return;
  leaveFamily(db, memberId, at);
}

/** Chores of the member's own family. */
const OWN_FAMILY = "chore.familyId = (SELECT familyId FROM member WHERE member.id = ?2)";

/**
 * A live manager manages every chore; anyone else only the chores they added.
 * Not an access check on its own: callers also need canSeeChore, which holds the family line.
 */
export function canManageChore(db: Database, memberId: number, choreId: number): boolean {
  return isLiveManager(db, memberId) || db.query(
    "SELECT 1 FROM chore WHERE id = ? AND createdBy = ?",
  ).get(choreId, memberId) !== null;
}

/** False when the chore is missing, in another family, or someone else's private chore. Deleted chores count as seen. */
export function canSeeChore(db: Database, memberId: number, choreId: number): boolean {
  return db.query(`SELECT 1 FROM chore WHERE id = ?1 AND ${OWN_FAMILY} AND (private = 0 OR createdBy = ?2)`)
    .get(choreId, memberId) !== null;
}

/** False when the caller is not a live manager. Resets the caller's own family's link. */
export function resetFamilyKey(db: Database, callerId: number, familyKey: string): boolean {
  const reset = db.transaction(() => {
    if (!isLiveManager(db, callerId)) return false;
    db.query("UPDATE family SET familyKey = ? WHERE id = (SELECT familyId FROM member WHERE id = ?)").run(familyKey, callerId);
    return true;
  });
  return reset.immediate();
}

export type Invite = { code: string; createdBy: number; createdAt: number; usedAt: number | null; familyId: number | null };

/** Only the first family's owner may invite new families. */
export function canInviteFamily(db: Database, memberId: number): boolean {
  return inviterId(db) === memberId;
}

/** False when the caller may not invite new families. */
export function insertInvite(db: Database, code: string, createdBy: number, createdAt: number): boolean {
  return db.query(`
    INSERT INTO invite (code, createdBy, createdAt) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM family WHERE id = 1 AND ownerMemberId = ?2)
  `).run(code, createdBy, createdAt).changes > 0;
}

export type InviteRequest = { id: number; name: string; email: string; createdAt: number };

/** The new row's id; "repeat" for an email already asking; "busy" once 10 new requests came in the past hour. */
export function insertInviteRequest(db: Database, name: string, email: string, at: number): number | "repeat" | "busy" {
  return db.transaction(() => {
    if (db.query("SELECT 1 FROM invite_request WHERE email = ?").get(email)) return "repeat" as const;
    const recent = db.query<{ n: number }, [number]>("SELECT COUNT(*) AS n FROM invite_request WHERE createdAt > ?").get(at - 3_600_000)!.n;
    if (recent >= 10) return "busy" as const;
    return Number(db.query("INSERT INTO invite_request (name, email, createdAt) VALUES (?, ?, ?)").run(name, email, at).lastInsertRowid);
  }).immediate();
}

/** Only the ones still waiting for a link. */
export function listInviteRequests(db: Database): InviteRequest[] {
  return db.query<InviteRequest, []>(
    "SELECT id, name, email, createdAt FROM invite_request WHERE sentAt IS NULL ORDER BY createdAt DESC, id DESC",
  ).all();
}

export function getWaitingInviteRequest(db: Database, id: number): InviteRequest | null {
  return db.query<InviteRequest, [number]>("SELECT id, name, email, createdAt FROM invite_request WHERE id = ? AND sentAt IS NULL").get(id);
}

/** How many links went out by themselves, toward the first 100. */
export function countAutoSent(db: Database): number {
  return db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM invite_request WHERE sentAuto = 1").get()!.n;
}

export function countSentByHand(db: Database): number {
  return db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM invite_request WHERE sentAt IS NOT NULL AND sentAuto = 0").get()!.n;
}

/** Marks a waiting request sent; false when it was gone or sent already. Marked before the email, so it goes once. */
export function markInviteRequestSent(db: Database, id: number, at: number, auto: boolean): boolean {
  return db.query("UPDATE invite_request SET sentAt = ?, sentAuto = ? WHERE id = ? AND sentAt IS NULL").run(at, auto ? 1 : 0, id).changes > 0;
}

/** Puts a request back to waiting after its email failed. */
export function unmarkInviteRequestSent(db: Database, id: number): void {
  db.query("UPDATE invite_request SET sentAt = NULL, sentAuto = 0 WHERE id = ?").run(id);
}

export function deleteInviteRequest(db: Database, id: number): boolean {
  return db.query("DELETE FROM invite_request WHERE id = ?").run(id).changes > 0;
}

/** The first family's owner: the one who invites new families, and hears invite requests. */
export function inviterId(db: Database): number | null {
  return db.query<{ ownerMemberId: number | null }, []>("SELECT ownerMemberId FROM family WHERE id = 1").get()?.ownerMemberId ?? null;
}

/** Drops a new-family link nobody received; a used link stays. */
export function deleteUnusedInvite(db: Database, code: string): void {
  db.query("DELETE FROM invite WHERE code = ? AND usedAt IS NULL").run(code);
}

export function getInvite(db: Database, code: string): Invite | null {
  return db.query<Invite, [string]>("SELECT * FROM invite WHERE code = ?").get(code);
}

/**
 * Starts a family: the starter owns and manages it, with one sample chore.
 * With an invite `code`, it uses the invite once; with `code: null` (open sign-up) no invite is needed.
 * Runs inside the caller's IMMEDIATE transaction, so two phones racing one invite get one family.
 */
export function startFamily(
  db: Database,
  start: {
    code: string | null; familyKey: string; name: string; timeZone: string;
    member: Omit<NewMember, "familyId">; sample: { name: string; emoji: string };
  },
): { ok: true; family: Family; member: Member } | { ok: false; code: "LINK_INVALID" | "INVITE_USED" } {
  const at = start.member.createdAt;
  if (start.code !== null) {
    if (!getInvite(db, start.code)) return { ok: false, code: "LINK_INVALID" };
    if (db.query("UPDATE invite SET usedAt = ? WHERE code = ? AND usedAt IS NULL").run(at, start.code).changes === 0) {
      return { ok: false, code: "INVITE_USED" };
    }
  }
  // One push key pair serves the whole server.
  const familyId = Number(db.query(`
    INSERT INTO family (familyKey, vapidPublicKey, vapidPrivateKey, createdAt, name, timeZone)
    SELECT ?, vapidPublicKey, vapidPrivateKey, ?, ?, ? FROM family WHERE id = 1
  `).run(start.familyKey, at, start.name, start.timeZone).lastInsertRowid);
  if (start.code !== null) db.query("UPDATE invite SET familyId = ? WHERE code = ?").run(familyId, start.code);
  const inserted = insertMember(db, { ...start.member, familyId });
  if (!inserted.ok) throw new Error("A new family already had a member");
  insertChore(db, {
    familyId,
    name: start.sample.name,
    emoji: start.sample.emoji,
    note: null,
    schedule: { kind: "daily" },
    createdAt: at,
    createdBy: inserted.member.id,
  }, ["07:00"]);
  return { ok: true, family: getFamily(db, familyId)!, member: getMember(db, inserted.member.id)! };
}

type MemberUpdates = Partial<Pick<Member, "name" | "color" | "emoji" | "language">>;

export function updateMember(db: Database, id: number, fields: MemberUpdates): MemberResult {
  const assignments: string[] = [];
  const values: string[] = [];

  if (fields.name !== undefined) {
    assignments.push("name = ?", "nameKey = ?");
    values.push(fields.name, fields.name.normalize("NFC").toLowerCase());
  }
  if (fields.color !== undefined) {
    assignments.push("color = ?");
    values.push(fields.color);
  }
  if (fields.emoji !== undefined) {
    assignments.push("emoji = ?");
    values.push(fields.emoji);
  }
  if (fields.language !== undefined) {
    assignments.push("language = ?");
    values.push(fields.language);
  }

  if (assignments.length === 0) {
    const member = getMember(db, id);
    if (!member) throw new Error(`Member ${id} does not exist`);
    return { ok: true, member };
  }

  try {
    db.query(`UPDATE member SET ${assignments.join(", ")} WHERE id = ?`).run(...values, id);
    const member = getMember(db, id);
    if (!member) throw new Error(`Member ${id} does not exist`);
    return { ok: true, member };
  } catch (error) {
    if (isUniqueConstraint(error)) {
      return { ok: false, reason: "NAME_TAKEN" };
    }
    throw error;
  }
}

export function insertDevice(
  db: Database,
  device: Pick<Device, "memberId" | "deviceKey" | "createdAt">,
): Device {
  const result = db.query(`
    INSERT INTO device (memberId, deviceKey, createdAt)
    VALUES (?, ?, ?)
  `).run(device.memberId, device.deviceKey, device.createdAt);
  return db
    .query<Device, [number]>("SELECT * FROM device WHERE id = ?")
    .get(Number(result.lastInsertRowid))!;
}

export function getDeviceByKey(db: Database, deviceKey: string): CallerDevice | null {
  return db.query<CallerDevice, [string]>(`
    SELECT device.*, member.familyId, family.timeZone FROM device
    JOIN member ON member.id = device.memberId JOIN family ON family.id = member.familyId
    WHERE device.deviceKey = ?
  `).get(deviceKey);
}

/** Drops the phone's device: a phone belongs to one family, so joining another leaves the old one. */
export function deleteDevice(db: Database, deviceKey: string): void {
  db.query("DELETE FROM device WHERE deviceKey = ?").run(deviceKey);
}

export function deviceExists(db: Database, deviceId: number): boolean {
  return db.query<{ present: number }, [number]>(
    "SELECT 1 AS present FROM device WHERE id = ?",
  ).get(deviceId) !== null;
}

type PushSubscription = { endpoint: string; p256dh: string; auth: string };

export function setDevicePush(
  db: Database,
  deviceId: number,
  subscription: PushSubscription,
): void {
  const setPush = db.transaction(() => {
    db.query(`
      UPDATE device
      SET pushEndpoint = NULL, pushP256dh = NULL, pushAuth = NULL
      WHERE id <> ? AND pushEndpoint = ?
    `).run(deviceId, subscription.endpoint);
    const result = db.query(`
      UPDATE device
      SET pushEndpoint = ?, pushP256dh = ?, pushAuth = ?
      WHERE id = ?
    `).run(
      subscription.endpoint,
      subscription.p256dh,
      subscription.auth,
      deviceId,
    );
    if (result.changes === 0) {
      throw new Error(`Device ${deviceId} does not exist`);
    }
  });

  setPush();
}

export function clearDevicePush(
  db: Database,
  deviceId: number,
  endpoint?: string,
): void {
  if (endpoint === undefined) {
    db.query(`
      UPDATE device
      SET pushEndpoint = NULL, pushP256dh = NULL, pushAuth = NULL
      WHERE id = ?
    `).run(deviceId);
    return;
  }

  db.query(`
    UPDATE device
    SET pushEndpoint = NULL, pushP256dh = NULL, pushAuth = NULL
    WHERE id = ? AND pushEndpoint = ?
  `).run(deviceId, endpoint);
}

type PushTarget = Omit<Device, "pushEndpoint" | "pushP256dh" | "pushAuth"> & {
  pushEndpoint: string;
  pushP256dh: string;
  pushAuth: string;
  language: Language;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  timeZone: string;
};

/**
 * Devices to alert, in the chore's family only, with that family's push keys: never the marker's (null for none),
 * never a member who muted the chore, only the creator's for a private chore.
 */
export function pushTargets(
  db: Database,
  excludeMemberId: number | null,
  choreId: number,
): PushTarget[] {
  return db.query<PushTarget, [number | null, number]>(`
    SELECT device.*, member.language, family.vapidPublicKey, family.vapidPrivateKey, family.timeZone
    FROM device
    JOIN member ON member.id = device.memberId
    JOIN family ON family.id = member.familyId
    WHERE device.pushEndpoint IS NOT NULL
      AND device.pushP256dh IS NOT NULL
      AND device.pushAuth IS NOT NULL
      AND member.familyId = (SELECT familyId FROM chore WHERE chore.id = ?2)
      AND device.memberId IS NOT ?1
      AND NOT EXISTS (SELECT 1 FROM mute WHERE mute.memberId = device.memberId AND mute.choreId = ?2)
      AND NOT EXISTS (SELECT 1 FROM chore WHERE chore.id = ?2 AND chore.private = 1 AND chore.createdBy IS NOT device.memberId)
    ORDER BY device.createdAt, device.id
  `).all(excludeMemberId, choreId);
}

/** One member's devices with alerts on; mutes do not apply. */
export function memberPushTargets(db: Database, memberId: number): PushTarget[] {
  return db.query<PushTarget, [number]>(`
    SELECT device.*, member.language, family.vapidPublicKey, family.vapidPrivateKey, family.timeZone
    FROM device
    JOIN member ON member.id = device.memberId
    JOIN family ON family.id = member.familyId
    WHERE device.pushEndpoint IS NOT NULL
      AND device.pushP256dh IS NOT NULL
      AND device.pushAuth IS NOT NULL
      AND device.memberId = ?
    ORDER BY device.createdAt, device.id
  `).all(memberId);
}

export function getSlot(db: Database, slotId: number): SlotRow | null {
  return db.query<SlotRow, [number]>("SELECT * FROM slot WHERE id = ?").get(slotId);
}

export function getMark(db: Database, date: string, slotId: number): Mark | null {
  return db
    .query<Mark, [string, number]>("SELECT * FROM mark WHERE date = ? AND slotId = ?")
    .get(date, slotId);
}

function alertFacts(db: Database, slot: SlotRow): MarkAlertFacts & { chore: ChoreRow } {
  const chore = db.query<ChoreRow, [number]>("SELECT * FROM chore WHERE id = ?").get(slot.choreId)!;
  return { chore, choreId: chore.id, choreName: chore.name, choreEmoji: chore.emoji, slotTime: chore.allDay ? null : slot.time };
}

export function insertMark(
  db: Database,
  mark: Mark,
):
  | ({ ok: true; mark: Mark } & MarkAlertFacts)
  | { ok: false; existing: Mark }
  | { ok: false; code: MarkBlock } {
  // Checks and insert share one IMMEDIATE transaction: the first tap wins.
  const insert = db.transaction((candidate: Mark) => {
    const slot = getSlot(db, candidate.slotId);
    if (!slot || !canSeeChore(db, candidate.memberId, slot.choreId)) return { ok: false as const, code: "SLOT_NOT_FOUND" as const };
    if (slot.removedAt !== null) return { ok: false as const, code: "SLOT_REMOVED" as const };
    const { chore, ...facts } = alertFacts(db, slot);
    if (chore.deletedAt !== null) return { ok: false as const, code: "CHORE_DELETED" as const };
    const recorded = candidate.date === localDate(candidate.markedAt, choreZone(db, chore.id)) ? null : recordedDay(db, candidate.date, candidate.slotId);
    const paused = recorded === null
      ? isPausedOn(chore.paused === 1, chore.pausedUntil, candidate.date)
      : recorded.paused === 1;
    if (paused) {
      return { ok: false as const, code: "CHORE_PAUSED" as const };
    }
    if (!isDue(scheduleFromRow(chore), candidate.date)) {
      return { ok: false as const, code: "NOT_DUE_TODAY" as const };
    }
    if (getSkip(db, chore.id, candidate.date)) return { ok: false as const, code: "SKIPPED" as const };

    const result = db.query(`
      INSERT INTO mark (date, slotId, memberId, markedAt)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(date, slotId) DO NOTHING
    `).run(candidate.date, candidate.slotId, candidate.memberId, candidate.markedAt);
    const stored = getMark(db, candidate.date, candidate.slotId)!;
    if (result.changes > 0) return { ok: true as const, mark: stored, ...facts };
    return { ok: false as const, existing: stored };
  });

  return insert.immediate(mark);
}

export function deleteMark(
  db: Database,
  date: string,
  slotId: number,
  memberId: number,
): (Mark & MarkAlertFacts) | null {
  const remove = db.transaction(() => {
    const nowMs = now();
    const deleted = db.query<Mark, [string, number, number]>(`
      DELETE FROM mark
      WHERE date = ? AND slotId = ? AND memberId = ?
      RETURNING *
    `).get(date, slotId, memberId);
    const member = db.query<{ familyId: number }, [number]>("SELECT familyId FROM member WHERE id = ?").get(memberId);
    if (member) recordToday(db, member.familyId, nowMs, "tick");
    if (!deleted) return null;
    const { chore: _chore, ...facts } = alertFacts(db, getSlot(db, slotId)!);
    return { ...deleted, ...facts };
  });

  return remove.immediate();
}

export function insertChore(
  db: Database,
  chore: NewChore,
  times: string[],
): number {
  const { schedule } = chore;
  const insert = db.transaction(() => {
    const nowMs = now();
    recordToday(db, chore.familyId, nowMs, "tick");
    const choreId = Number(db.query(`
      INSERT INTO chore (name, emoji, note, scheduleKind, weekdays, everyN, everyUnit, anchorDate, fromLastDone, monthDays,
        allDay, createdAt, createdBy, private, familyId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      chore.name,
      chore.emoji,
      chore.note,
      schedule.kind,
      ...scheduleColumns(schedule),
      times.length === 0 ? 1 : 0,
      chore.createdAt,
      chore.createdBy ?? null,
      chore.private ? 1 : 0,
      chore.familyId,
    ).lastInsertRowid);
    const addSlot = db.query("INSERT INTO slot (choreId, time) VALUES (?, ?)");
    for (const time of times.length === 0 ? [ALL_DAY_TIME] : times) addSlot.run(choreId, time);
    recordToday(db, chore.familyId, nowMs, "write");
    return choreId;
  });

  return insert.immediate();
}

/** weekdays, everyN, everyUnit, anchorDate, fromLastDone, monthDays: the schedule's columns in chore order. */
function scheduleColumns(schedule: Schedule): [number | null, number | null, RepeatUnit | null, string | null, 0 | 1, number | null] {
  const everyN = schedule.kind === "everyN" ? schedule : null;
  return [
    schedule.kind === "weekdays" ? weekdaysToMask(schedule.weekdays) : null,
    everyN?.n ?? null,
    everyN?.unit ?? null,
    everyN?.anchorDate ?? null,
    everyN?.fromLastDone ? 1 : 0,
    schedule.kind === "monthly" ? weekdaysToMask(schedule.monthDays) : null,
  ];
}

export function scheduleFromRow(
  row: Pick<ChoreRow, "scheduleKind" | "weekdays" | "everyN" | "everyUnit" | "anchorDate" | "fromLastDone" | "monthDays">,
): Schedule {
  switch (row.scheduleKind) {
    case "daily":
      return { kind: "daily" };
    case "weekdays":
      return { kind: "weekdays", weekdays: maskToWeekdays(row.weekdays!) };
    case "everyN":
      return { kind: "everyN", n: row.everyN!, unit: row.everyUnit!, anchorDate: row.anchorDate!, fromLastDone: row.fromLastDone === 1 };
    case "monthly":
      return { kind: "monthly", monthDays: maskToMonthDays(row.monthDays!) };
  }
}

type MarkForSlot = { memberId: number; markedAt: number };

export function overdueDate(db: Database, slotId: number, today: string): string | null {
  const slot = getSlot(db, slotId);
  if (!slot || slot.removedAt !== null) return null;
  const chore = db.query<ChoreRow, [number]>("SELECT * FROM chore WHERE id = ?").get(slot.choreId);
  if (!chore || chore.deletedAt !== null) return null;
  const schedule = scheduleFromRow(chore);
  if (isDue(schedule, today) || isPausedOn(chore.paused === 1, chore.pausedUntil, today)) return null;
  const date = db.query<{ date: string | null }, [number, string]>(`
    SELECT MAX(slotDay.date) AS date FROM slotDay JOIN slot ON slot.id = slotDay.slotId
    WHERE slot.choreId = ? AND slotDay.date < ?
  `).get(chore.id, today)!.date;
  if (date === null || !isDue(schedule, date)) return null;
  const recorded = recordedDay(db, date, slotId);
  return recorded?.paused === 0 && recorded.lateStart === 0 ? date : null;
}

export function getSkip(db: Database, choreId: number, date: string): Skip | null {
  return db.query<Skip, [number, string]>("SELECT date, memberId, skippedAt FROM skip WHERE choreId = ? AND date = ?")
    .get(choreId, date);
}

const liveSlotIds = (db: Database, choreId: number) =>
  db.query<{ id: number }, [number]>("SELECT id FROM slot WHERE choreId = ? AND removedAt IS NULL").all(choreId).map(({ id }) => id);

/** The slot's days-late turn, as Today shows it. One done on an earlier day is closed; one done today stays open until tomorrow. */
function lateTurn(db: Database, slotId: number, today: string): string | null {
  const date = overdueDate(db, slotId, today);
  if (date === null) return null;
  const mark = getMark(db, date, slotId);
  return mark === null || localDate(mark.markedAt, choreZone(db, getSlot(db, slotId)!.choreId)) === today ? date : null;
}

/** The chore's open turn: today when due and not paused, else its days-late turn. Skips do not count. */
function openTurn(db: Database, chore: ChoreRow, today: string): string | null {
  if (isDue(scheduleFromRow(chore), today) && !isPausedOn(chore.paused === 1, chore.pausedUntil, today)) return today;
  for (const slotId of liveSlotIds(db, chore.id)) {
    const date = lateTurn(db, slotId, today);
    if (date !== null) return date;
  }
  return null;
}

/** Turns in a row before `before` that were neither done nor skipped; paused and late-start turns pass over. */
function missedTurns(db: Database, choreId: number, before: string): number {
  const turns = db.query<{ marked: 0 | 1; skipped: 0 | 1; passed: 0 | 1 }, [number, string]>(`
    SELECT MAX(EXISTS (SELECT 1 FROM mark WHERE mark.date = slotDay.date AND mark.slotId = slotDay.slotId)) AS marked,
      MAX(EXISTS (SELECT 1 FROM skip WHERE skip.choreId = slot.choreId AND skip.date = slotDay.date)) AS skipped,
      MIN(slotDay.paused = 1 OR slotDay.lateStart = 1) AS passed
    FROM slotDay JOIN slot ON slot.id = slotDay.slotId
    WHERE slot.choreId = ? AND slotDay.date < ?
    GROUP BY slotDay.date ORDER BY slotDay.date DESC
  `).all(choreId, before);
  let missed = 0;
  for (const turn of turns) {
    if (turn.marked === 1 || turn.skipped === 1) break;
    if (turn.passed === 0) missed += 1;
  }
  return missed;
}

const visibleLiveChore = (db: Database, memberId: number, choreId: number) => db.query<ChoreRow, [number, number]>(
  `SELECT * FROM chore WHERE id = ?1 AND deletedAt IS NULL AND ${OWN_FAMILY} AND (private = 0 OR createdBy = ?2)`,
).get(choreId, memberId);

/** Skips the chore's open turn for the whole family. Chores with 2+ times are never skipped. */
export function skipTurn(
  db: Database,
  choreId: number,
  memberId: number,
  at: number,
):
  | { ok: true; skip: Skip; created: boolean }
  | { ok: false; code: "CHORE_NOT_FOUND" | "CANNOT_SKIP" }
  | { ok: false; code: "ALREADY_SKIPPED"; skip: Skip } {
  const skip = db.transaction(() => {
    const chore = visibleLiveChore(db, memberId, choreId);
    if (!chore) return { ok: false as const, code: "CHORE_NOT_FOUND" as const };
    const date = liveSlotIds(db, choreId).length === 1 ? openTurn(db, chore, localDate(at, choreZone(db, choreId))) : null;
    if (date === null) return { ok: false as const, code: "CANNOT_SKIP" as const };
    const existing = getSkip(db, choreId, date);
    if (existing) {
      return existing.memberId === memberId
        ? { ok: true as const, skip: existing, created: false }
        : { ok: false as const, code: "ALREADY_SKIPPED" as const, skip: existing };
    }
    const marked = db.query("SELECT 1 FROM mark JOIN slot ON slot.id = mark.slotId WHERE slot.choreId = ? AND mark.date = ?")
      .get(choreId, date);
    if (marked) return { ok: false as const, code: "CANNOT_SKIP" as const };
    db.query("INSERT INTO skip (choreId, date, memberId, skippedAt) VALUES (?, ?, ?, ?)").run(choreId, date, memberId, at);
    return { ok: true as const, skip: getSkip(db, choreId, date)!, created: true };
  });
  return skip.immediate();
}

/** Undoes the caller's skip, only while its turn is still the open turn. */
export function unskipTurn(
  db: Database,
  choreId: number,
  memberId: number,
  today: string,
):
  | { ok: true; removed: boolean }
  | { ok: false; code: "CHORE_NOT_FOUND" }
  | { ok: false; code: "NOT_YOUR_SKIP"; skip: Skip } {
  const unskip = db.transaction(() => {
    const chore = visibleLiveChore(db, memberId, choreId);
    if (!chore) return { ok: false as const, code: "CHORE_NOT_FOUND" as const };
    const date = openTurn(db, chore, today);
    const existing = date === null ? null : getSkip(db, choreId, date);
    if (!existing) return { ok: true as const, removed: false };
    if (existing.memberId !== memberId) return { ok: false as const, code: "NOT_YOUR_SKIP" as const, skip: existing };
    db.query("DELETE FROM skip WHERE choreId = ? AND date = ?").run(choreId, existing.date);
    return { ok: true as const, removed: true };
  });
  return unskip.immediate();
}

/** Adds or removes the caller's per-chore mute after confirming the chore is still live. */
export function setChoreMuted(db: Database, memberId: number, choreId: number, muted: boolean): boolean {
  const setMuted = db.transaction(() => {
    const chore = db.query<ChoreRow, [number]>("SELECT * FROM chore WHERE id = ?").get(choreId);
    if (!chore || chore.deletedAt !== null || !canSeeChore(db, memberId, choreId)) return false;
    if (muted) {
      db.query("INSERT OR IGNORE INTO mute (memberId, choreId) VALUES (?, ?)").run(memberId, choreId);
    } else {
      db.query("DELETE FROM mute WHERE memberId = ? AND choreId = ?").run(memberId, choreId);
    }
    return true;
  });
  return setMuted.immediate();
}

/** The live chores `memberId` may see, as Today shows them. */
export function listTodayChores(db: Database, date: string, memberId: number): ChoreJson[] {
  const chores = db
    .query<ChoreRow, [number]>(`
      SELECT * FROM chore WHERE deletedAt IS NULL
        AND familyId = (SELECT familyId FROM member WHERE id = ?1) AND (private = 0 OR createdBy = ?1)
    `)
    .all(memberId);

  const built = chores.map((chore) => {
    const schedule = scheduleFromRow(chore);
    const slots = db
      .query<SlotRow, [number]>("SELECT * FROM slot WHERE choreId = ? AND removedAt IS NULL ORDER BY time")
      .all(chore.id)
      .map((slot) => {
        const mark = db
          .query<MarkForSlot, [string, number]>("SELECT memberId, markedAt FROM mark WHERE date = ? AND slotId = ?")
          .get(date, slot.id);
        return {
          id: slot.id,
          time: chore.allDay ? null : slot.time,
          mark,
        };
      });

    let overdue: ChoreJson["overdue"] = null;
    for (const slot of slots) {
      const missedDate = lateTurn(db, slot.id, date);
      if (missedDate === null) continue;
      const mark = db.query<MarkForSlot, [string, number]>(
        "SELECT memberId, markedAt FROM mark WHERE date = ? AND slotId = ?",
      ).get(missedDate, slot.id);
      overdue ??= {
        date: missedDate,
        days: daysBetween(missedDate, date),
        slots: [],
      };
      overdue.slots.push({ id: slot.id, time: slot.time, mark });
    }

    const turn = openTurn(db, chore, date);
    const muted = db
      .query<{ muted: 1 }, [number, number]>(
        "SELECT 1 AS muted FROM mute WHERE memberId = ? AND choreId = ?",
      )
      .get(memberId, chore.id) !== null;

    return {
      id: chore.id,
      name: chore.name,
      emoji: chore.emoji,
      note: chore.note,
      schedule,
      pause: isPausedOn(chore.paused === 1, chore.pausedUntil, date) ? { until: chore.pausedUntil } : null,
      dueToday: isDue(schedule, date),
      overdue,
      muted,
      createdBy: chore.createdBy,
      private: chore.private === 1,
      skip: turn === null ? null : getSkip(db, chore.id, turn),
      // Chores with 2+ times are exempt; one counting from last done is late, never missed.
      missed: slots.length >= 2 || chore.fromLastDone === 1 ? 0 : missedTurns(db, chore.id, turn ?? date),
      allDay: chore.allDay === 1,
      slots,
    };
  });

  return built.sort(compareChores);
}

export function updateChore(
  db: Database,
  choreId: number,
  changes: CheckedChoreFields,
  today: string,
  at: number,
): { ok: true } | { ok: false; code: "CHORE_NOT_FOUND" | "SLOT_NOT_FOUND" | "NO_TIME" } {
  const update = db.transaction(() => {
    const row = db.query<ChoreRow, [number]>("SELECT * FROM chore WHERE id = ?").get(choreId);
    if (!row || row.deletedAt !== null) return { ok: false as const, code: "CHORE_NOT_FOUND" as const };

    // No time means all day, which a chore due every day can't be.
    const allDay = changes.slots ? changes.slots.length === 0 : row.allDay === 1;
    if (allDay && isEveryDay(changes.schedule ?? scheduleFromRow(row))) return { ok: false as const, code: "NO_TIME" as const };

    // Plan slots before any write, so a bad slot id leaves the chore untouched.
    let plan: SlotPlan | null = null;
    if (changes.slots) {
      const slots = db.query<SlotRow, [number]>("SELECT * FROM slot WHERE choreId = ? ORDER BY time").all(choreId);
      const live = slots.filter((slot) => slot.removedAt === null);
      // The first slot carries over between timed and all day, so today's mark stays.
      let incoming = changes.slots;
      if (allDay) incoming = [{ id: live[0]?.id, time: ALL_DAY_TIME }];
      else if (row.allDay === 1 && incoming.every(({ id }) => id === undefined)) {
        incoming = [{ ...incoming[0], id: live[0]?.id }, ...incoming.slice(1)];
      }
      const planned = planSlots(
        live,
        slots.filter((slot): slot is SlotRow & { removedAt: number } => slot.removedAt !== null),
        incoming,
      );
      if (planned === "SLOT_NOT_FOUND") return { ok: false as const, code: planned };
      plan = planned;
    }
    const skippedTurn = plan ? openTurn(db, row, today) : null;

    const nowMs = now();
    recordToday(db, row.familyId, nowMs, "tick");
    const set: Record<string, string | number | null> = {};
    if (changes.name !== undefined) set.name = changes.name;
    if (changes.emoji !== undefined) set.emoji = changes.emoji;
    if (changes.note !== undefined) set.note = changes.note;
    const { schedule, pause } = changes;
    if (schedule) {
      // A changed cycle counts from today; an unchanged one keeps its anchor.
      const fromLastDone = schedule.kind === "everyN" && (schedule.fromLastDone ?? false);
      const sameCycle = schedule.kind === "everyN" && row.scheduleKind === "everyN" && row.everyN === schedule.n
        && row.everyUnit === schedule.unit && (row.fromLastDone === 1) === fromLastDone;
      const full: Schedule = schedule.kind === "everyN"
        ? { ...schedule, anchorDate: sameCycle ? row.anchorDate! : today, fromLastDone }
        : schedule;
      set.scheduleKind = schedule.kind;
      [set.weekdays, set.everyN, set.everyUnit, set.anchorDate, set.fromLastDone, set.monthDays] = scheduleColumns(full);
    }
    if (pause) {
      set.paused = pause.paused ? 1 : 0;
      set.pausedUntil = pause.paused ? pause.pausedUntil : null;
    }
    if (changes.private !== undefined) set.private = changes.private ? 1 : 0;
    if (changes.slots) set.allDay = allDay ? 1 : 0;
    const columns = Object.keys(set);
    if (columns.length > 0) {
      db.query(`UPDATE chore SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`)
        .run(...Object.values(set), choreId);
    }

    if (plan) {
      const removeSlot = db.query("UPDATE slot SET removedAt = ? WHERE id = ?");
      for (const id of plan.remove) removeSlot.run(at, id);
      // Two passes so a time swap never meets the live-time unique index:
      // park every updated slot outside the index, then set its final time.
      for (const { id } of plan.update) removeSlot.run(at, id);
      const placeSlot = db.query("UPDATE slot SET time = ?, removedAt = NULL WHERE id = ?");
      for (const { id, time } of plan.update) placeSlot.run(time, id);
      const reviveSlot = db.query("UPDATE slot SET removedAt = NULL WHERE id = ?");
      for (const id of plan.revive) reviveSlot.run(id);
      const addSlot = db.query("INSERT INTO slot (choreId, time) VALUES (?, ?)");
      for (const time of plan.add) addSlot.run(choreId, time);
    }
    // A chore with 2+ times is never skipped: a second time ends the skip on its open turn.
    if (skippedTurn !== null && liveSlotIds(db, choreId).length >= 2) {
      db.query("DELETE FROM skip WHERE choreId = ? AND date = ?").run(choreId, skippedTurn);
    }
    recordToday(db, row.familyId, nowMs, "write");
    return { ok: true as const };
  });

  return update.immediate();
}

export function deleteChore(db: Database, choreId: number, at: number): boolean {
  const remove = db.transaction(() => {
    const nowMs = now();
    const chore = db.query<{ familyId: number }, [number]>("SELECT familyId FROM chore WHERE id = ?").get(choreId);
    if (!chore) return false;
    recordToday(db, chore.familyId, nowMs, "tick");
    const deleted = db.query("UPDATE chore SET deletedAt = coalesce(deletedAt, ?) WHERE id = ?").run(at, choreId).changes > 0;
    recordToday(db, chore.familyId, nowMs, "write");
    return deleted;
  });

  return remove.immediate();
}
