import type { Database } from "bun:sqlite";

import { listTodayChores, type Family } from "./db";
import type {
  HistoryChoreJson,
  HistoryDayJson,
  HistoryJson,
  HistoryLineJson,
  HistoryOutcomeJson,
} from "./shared/constants";
import { addDays, localDate, now } from "./time";

type ChipRow = { id: number; name: string; emoji: string; deletedAt: number | null };
type LineRow = {
  slotId: number;
  choreId: number;
  name: string;
  time: string | null;
  paused: 0 | 1;
  memberId: number | null;
  markedAt: number | null;
  skippedBy: number | null;
};

/** The viewer (always bound second) sees their own family's chores, minus others' private ones. */
const VIEWER_SEES = "chore.familyId = (SELECT familyId FROM member WHERE member.id = ?2) AND (chore.private = 0 OR chore.createdBy = ?2)";

function chipOrder(db: Database, today: string, viewerId: number): HistoryChoreJson[] {
  const rows = db.query<ChipRow, [string, number]>(`
    SELECT DISTINCT chore.id, chore.name, chore.emoji, chore.deletedAt
    FROM chore
    JOIN slot ON slot.choreId = chore.id
    JOIN slotDay ON slotDay.slotId = slot.id
    WHERE slotDay.date < ? AND ${VIEWER_SEES}
  `).all(today, viewerId);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const live = listTodayChores(db, today, viewerId)
    .filter((chore) => byId.has(chore.id))
    .map(({ id, name, emoji }) => ({ id, name, emoji, deleted: false }));
  const deleted = rows
    .filter((row) => row.deletedAt !== null)
    .sort((a, b) => a.name.localeCompare(b.name, "vi") || a.id - b.id)
    .map(({ id, name, emoji }) => ({ id, name, emoji, deleted: true }));
  return [...live, ...deleted];
}

function outcome(row: LineRow): HistoryOutcomeJson {
  if (row.memberId !== null && row.markedAt !== null) {
    return {
      kind: "done",
      memberId: row.memberId,
      markedAt: row.markedAt,
    };
  }
  if (row.skippedBy !== null) return { kind: "skipped", memberId: row.skippedBy };
  return row.paused === 1 ? { kind: "paused" } : { kind: "notDone" };
}

function linesForDate(db: Database, date: string, choreId: number | null, viewerId: number): HistoryLineJson[] {
  const select = `
    SELECT slotDay.slotId, slot.choreId, chore.name, CASE WHEN slotDay.allDay = 1 THEN NULL ELSE slotDay.time END AS time, slotDay.paused,
      mark.memberId, mark.markedAt, skip.memberId AS skippedBy
    FROM slotDay
    JOIN slot ON slot.id = slotDay.slotId
    JOIN chore ON chore.id = slot.choreId
    LEFT JOIN mark ON mark.date = slotDay.date AND mark.slotId = slotDay.slotId
    LEFT JOIN skip ON skip.choreId = slot.choreId AND skip.date = slotDay.date
    WHERE slotDay.date = ? AND ${VIEWER_SEES}
  `;
  const rows = choreId === null
    ? db.query<LineRow, [string, number]>(select).all(date, viewerId)
    : db.query<LineRow, [string, number, number]>(`${select} AND slot.choreId = ?`).all(date, viewerId, choreId);
  rows.sort((a, b) => (a.time ?? "").localeCompare(b.time ?? "")
    || a.name.localeCompare(b.name, "vi")
    || a.choreId - b.choreId);
  return rows.map((row) => ({
    slotId: row.slotId,
    choreId: row.choreId,
    time: row.time,
    outcome: outcome(row),
  }));
}

/** A read-only page of recorded days before `before`, as `viewerId` may see it. Query fields are validated by the route. */
export function historyPage(
  db: Database,
  family: Pick<Family, "createdAt" | "timeZone">,
  before: string | null,
  choreId: number | null,
  viewerId: number,
): HistoryJson {
  const today = localDate(now(), family.timeZone);
  const startDate = localDate(family.createdAt, family.timeZone);
  const end = before ?? today;
  const chores = chipOrder(db, today, viewerId);
  const days: HistoryDayJson[] = [];
  let nextBefore: string | null = null;

  if (end > startDate) {
    if (choreId === null) {
      for (let date = addDays(end, -1); date >= startDate && days.length < 7; date = addDays(date, -1)) {
        days.push({ date, lines: linesForDate(db, date, null, viewerId) });
      }
      const oldest = days.at(-1)?.date;
      if (oldest && addDays(startDate, 1) <= oldest) nextBefore = oldest;
    } else {
      const dates = db.query<{ date: string }, [number, string, string, string]>(`
        SELECT DISTINCT slotDay.date
        FROM slotDay JOIN slot ON slot.id = slotDay.slotId
        WHERE slot.choreId = ? AND slotDay.date < ? AND slotDay.date >= ? AND slotDay.date < ?
        ORDER BY slotDay.date DESC LIMIT 8
      `).all(choreId, end, startDate, today).map(({ date }) => date);
      for (const date of dates.slice(0, 7)) {
        days.push({ date, lines: linesForDate(db, date, choreId, viewerId) });
      }
      if (dates.length > 7) nextBefore = days[days.length - 1].date;
    }
  }

  return { today, startDate, chores, days, nextBefore };
}
