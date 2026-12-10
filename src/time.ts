const DAY_MS = 24 * 60 * 60 * 1000;

let nowOverride: number | null = null;

export function now(): number {
  return nowOverride === null ? Date.now() : nowOverride;
}

export function setNowOverride(ms: number | null): void {
  nowOverride = ms;
}

const clocks = new Map<string, Intl.DateTimeFormat>();

/** The calendar and clock fields at `ms` in an IANA zone; Intl applies daylight saving. */
function wallClock(ms: number, timeZone: string): Record<string, string> {
  let clock = clocks.get(timeZone);
  if (!clock) {
    const make = (zone?: string) => new Intl.DateTimeFormat("en-US", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    // An older phone may not know a newer zone name; its own clock is the closest guess.
    try { clock = make(timeZone); } catch { clock = make(); }
    clocks.set(timeZone, clock);
  }
  return Object.fromEntries(clock.formatToParts(ms).map(({ type, value }) => [type, value]));
}

/** The `YYYY-MM-DD` date at `ms` in a family's time zone. */
export function localDate(ms: number, timeZone: string): string {
  const { year, month, day } = wallClock(ms, timeZone);
  return `${year}-${month}-${day}`;
}

/** Minutes after 00:00 at `ms` in a family's time zone. */
export function minutesOfDay(ms: number, timeZone: string): number {
  const { hour, minute } = wallClock(ms, timeZone);
  return Number(hour) * 60 + Number(minute);
}

/** Milliseconds from `nowMs` to the next time the zone's wall clock reads `minutes` after 00:00. */
export function msUntilWallClock(nowMs: number, minutes: number, timeZone: string): number {
  const wait = (minutes - minutesOfDay(nowMs, timeZone) + 24 * 60) % (24 * 60) || 24 * 60;
  const wallNext = nowMs - (nowMs % 60_000) + wait * 60_000;
  // A daylight-saving change in between shifts the wall clock; step back onto the time unless that is already past.
  // If the time does not exist that day (clocks jump forward over it), this fires an hour early; the next run corrects it.
  const drift = (minutesOfDay(wallNext, timeZone) - minutes + 36 * 60) % (24 * 60) - 12 * 60;
  const fixed = wallNext - drift * 60_000;
  return (fixed > nowMs ? fixed : wallNext) - nowMs;
}

/** The zone this process runs in; it follows the TZ environment variable. */
export const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The proper name of a zone Intl knows, or null for anything else. */
export function knownTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** Adds calendar days to a `YYYY-MM-DD` date. */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Whole calendar days from one `YYYY-MM-DD` date to a later one. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}
