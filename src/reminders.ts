import type { Database } from "bun:sqlite";

import { advanceFromLastDone, getMark, getSkip, liveSlots, minutesOf, overdueDate, recordedThrough, recordToday, scheduleFromRow, type ChoreRow } from "./db";
import type { PushEvent, Pusher } from "./push";
import { isDue, isPausedOn } from "./schedule";
import { isEveryDay } from "./shared/constants";
import { addDays, daysBetween, now, vnDate, vnMinutesOfDay } from "./time";

const LATE_CAP = 21 * 60;

type TodayRow = {
  slotId: number;
  time: string;
  paused: 0 | 1;
  choreId: number;
  choreName: string;
  choreEmoji: string;
  marked: 0 | 1;
  skipped: 0 | 1;
} & Pick<ChoreRow, "scheduleKind" | "weekdays" | "everyN" | "everyUnit" | "anchorDate" | "fromLastDone" | "monthDays" | "allDay">;

/** Rows for dates the server was off: current state, both claims skipped, nothing sent. */
function fillMissedDates(db: Database, from: string, today: string): void {
  const live = liveSlots(db);
  const insert = db.query(`
    INSERT OR IGNORE INTO slotDay (date, slotId, time, paused, reminder, late, allDay) VALUES (?, ?, ?, ?, 'skipped', 'skipped', ?)
  `);
  for (let date = from; date < today; date = addDays(date, 1)) {
    for (const slot of live) {
      if (!isDue(scheduleFromRow(slot), date)) continue;
      insert.run(date, slot.slotId, slot.time, isPausedOn(slot.paused === 1, slot.pausedUntil, date) ? 1 : 0, slot.allDay);
    }
  }
}

/** One tick's writes. Returns the alerts it claimed (the caller sends them after commit), or "behind". */
function claimAlerts(db: Database, nowMs: number): PushEvent[] | "behind" {
  const { firstAt } = db.query<{ firstAt: number | null }, []>("SELECT MIN(createdAt) AS firstAt FROM family").get()!;
  if (firstAt === null) return [];
  const today = vnDate(nowMs);
  const through = recordedThrough(db);
  if (through !== null && today < through) return "behind";
  const firstMissed = through === null ? vnDate(firstAt) : addDays(through, 1);
  // Before the fill, so days the server was off see where the turn moved.
  advanceFromLastDone(db, today);
  fillMissedDates(db, firstMissed, today);
  recordToday(db, nowMs, "tick");
  // Every family ticks together, so a new family never gets days from before it started.
  db.query("UPDATE family SET recordedThrough = ?").run(today);

  const m = vnMinutesOfDay(nowMs);
  const rows = db.query<TodayRow, [string]>(`
    SELECT slotDay.slotId, slotDay.time, slotDay.paused, chore.id AS choreId,
      chore.name AS choreName, chore.emoji AS choreEmoji,
      chore.scheduleKind, chore.weekdays, chore.everyN, chore.everyUnit, chore.anchorDate, chore.fromLastDone, chore.monthDays, chore.allDay,
      EXISTS (SELECT 1 FROM mark WHERE mark.date = slotDay.date AND mark.slotId = slotDay.slotId) AS marked,
      EXISTS (SELECT 1 FROM skip WHERE skip.choreId = chore.id AND skip.date = slotDay.date) AS skipped
    FROM slotDay JOIN slot ON slot.id = slotDay.slotId JOIN chore ON chore.id = slot.choreId
    WHERE slotDay.date = ?1
    ORDER BY slotDay.time, slotDay.slotId
  `).all(today);
  // The IS NULL guard is the claim: only the tick that changes the row sends.
  const claim = (column: "reminder" | "late", value: "sent" | "skipped", slotId: number) => db
    .query(`UPDATE slotDay SET ${column} = ? WHERE date = ? AND slotId = ? AND ${column} IS NULL`)
    .run(value, today, slotId).changes > 0;

  const events: PushEvent[] = [];
  for (const row of rows) {
    const t = minutesOf(row.time);
    const facts = {
      date: today, slotId: row.slotId, choreId: row.choreId,
      choreName: row.choreName, choreEmoji: row.choreEmoji, slotTime: row.allDay ? null : row.time,
    };
    if (row.paused === 1 || row.marked === 1 || row.skipped === 1) {
      if (m >= t) claim("reminder", "skipped", row.slotId);
      if (m >= t + 60) claim("late", "skipped", row.slotId);
    } else if (m >= t + 60) {
      claim("reminder", "skipped", row.slotId);
      if (m > LATE_CAP || !isEveryDay(scheduleFromRow(row))) claim("late", "skipped", row.slotId);
      else if (claim("late", "sent", row.slotId)) events.push({ kind: "late", ...facts });
    } else if (m >= t && claim("reminder", "sent", row.slotId)) {
      events.push({ kind: "reminder", ...facts });
    }
  }
  for (const slot of liveSlots(db)) {
    const date = overdueDate(db, slot.slotId, today);
    if (date === null || getMark(db, date, slot.slotId)) continue;
    const t = minutesOf(slot.time);
    if (m < t || m >= t + 60 || m > LATE_CAP) continue;
    const claimed = db.query(`
      UPDATE slotDay SET overdueSentOn = ?1 WHERE date = ?2 AND slotId = ?3 AND overdueSentOn IS NOT ?1
    `).run(today, date, slot.slotId).changes > 0;
    // A skipped turn still claims its day, so undoing the skip sends nothing late.
    if (claimed && !getSkip(db, slot.id, date)) events.push({
      kind: "overdue", date, days: daysBetween(date, today),
      slotId: slot.slotId, choreId: slot.id, choreName: slot.name, choreEmoji: slot.emoji,
      slotTime: slot.allDay ? null : slot.time,
    });
  }
  return events;
}

export function createReminders(
  db: Database,
  pusher: Pusher,
  log: (line: string) => void = console.error,
): { tick(): void; start(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let behind = false;

  function tick(): void {
    let events: PushEvent[] | "behind";
    try {
      events = db.transaction(() => claimAlerts(db, now())).immediate();
    } catch (error) {
      log(`TICK_FAILED ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // Logged once per stretch of a clock behind, not every minute.
    if (events === "behind") {
      if (!behind) log("CLOCK_BEHIND");
      behind = true;
      return;
    }
    behind = false;
    // Sent synchronously after commit, so recipients (and mutes) are read at claim time.
    for (const event of events) pusher.send(event);
  }

  function schedule(): void {
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped) return;
      tick();
      schedule();
    }, 60_000 - (now() % 60_000));
  }

  return {
    tick,
    start() {
      tick();
      schedule();
    },
    stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
