import type { ChoreJson, Schedule } from "./shared/constants";

const DAY_MS = 24 * 60 * 60 * 1000;

function utcDay(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

function isoDate(dayUtc: number): string {
  return new Date(dayUtc).toISOString().slice(0, 10);
}

/** The month's day `day`, or its last day when the month is shorter. */
function clampedDay(year: number, month: number, day: number): number {
  return Date.UTC(year, month, Math.min(day, new Date(Date.UTC(year, month + 1, 0)).getUTCDate()));
}

/** `date` plus n days, weeks or months; a month step past the month's end lands on its last day. */
export function addInterval(date: string, n: number, unit: "day" | "week" | "month"): string {
  if (unit !== "month") return isoDate(utcDay(date) + n * (unit === "week" ? 7 : 1) * DAY_MS);
  const [year, month, day] = date.split("-").map(Number);
  return isoDate(clampedDay(year, month - 1 + n, day));
}

export function weekdaysToMask(days: number[]): number {
  return days.reduce((mask, day) => mask | (1 << (day - 1)), 0);
}

export function maskToWeekdays(mask: number): number[] {
  return [1, 2, 3, 4, 5, 6, 7].filter((day) => (mask & (1 << (day - 1))) !== 0);
}

/** Month days 1–31 from a mask built by weekdaysToMask (bit d-1 is day d). */
export function maskToMonthDays(mask: number): number[] {
  return Array.from({ length: 31 }, (_, index) => index + 1).filter((day) => (mask & (1 << (day - 1))) !== 0);
}

export function isDue(schedule: Schedule, date: string): boolean {
  const dayUtc = utcDay(date);
  switch (schedule.kind) {
    case "daily":
      return true;
    case "weekdays": {
      const isoDay = ((new Date(dayUtc).getUTCDay() + 6) % 7) + 1;
      return (weekdaysToMask(schedule.weekdays) & (1 << (isoDay - 1))) !== 0;
    }
    case "everyN": {
      if (schedule.fromLastDone) return date === schedule.anchorDate;
      const anchorUtc = utcDay(schedule.anchorDate);
      if (schedule.unit !== "month") {
        const elapsed = (dayUtc - anchorUtc) / DAY_MS;
        return elapsed >= 0 && elapsed % (schedule.unit === "week" ? 7 * schedule.n : schedule.n) === 0;
      }
      const day = new Date(dayUtc);
      const anchor = new Date(anchorUtc);
      const months = (day.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + day.getUTCMonth() - anchor.getUTCMonth();
      return months >= 0 && months % schedule.n === 0
        && dayUtc === clampedDay(day.getUTCFullYear(), day.getUTCMonth(), anchor.getUTCDate());
    }
    case "monthly": {
      const day = new Date(dayUtc);
      return schedule.monthDays.some((monthDay) => dayUtc === clampedDay(day.getUTCFullYear(), day.getUTCMonth(), monthDay));
    }
  }
}

export function isPausedOn(paused: boolean, pausedUntil: string | null, date: string): boolean {
  return paused && (pausedUntil === null || pausedUntil > date);
}

export function compareChores(a: ChoreJson, b: ChoreJson): number {
  if ((a.pause === null) !== (b.pause === null)) return a.pause === null ? -1 : 1;
  // An all-day chore (time null) sorts first.
  const timeOrder = (a.slots[0].time ?? "").localeCompare(b.slots[0].time ?? "");
  if (timeOrder !== 0) return timeOrder;
  const nameOrder = a.name.localeCompare(b.name, "vi", { numeric: true });
  return nameOrder !== 0 ? nameOrder : a.id - b.id;
}
