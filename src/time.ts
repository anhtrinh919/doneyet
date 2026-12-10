const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let nowOverride: number | null = null;

export function now(): number {
  return nowOverride === null ? Date.now() : nowOverride;
}

export function setNowOverride(ms: number | null): void {
  nowOverride = ms;
}

export function vnDate(ms: number): string {
  return new Date(ms + VIETNAM_OFFSET_MS).toISOString().slice(0, 10);
}

/** Adds calendar days to a `YYYY-MM-DD` date. */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Whole calendar days from one `YYYY-MM-DD` date to a later one. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/** UTC milliseconds for a wall-clock time in Vietnam (UTC+7). */
export function slotMs(date: string, time: string): number {
  return Date.parse(`${date}T${time}:00+07:00`);
}

export function vnMinutesOfDay(ms: number): number {
  const vietnamTime = new Date(ms + VIETNAM_OFFSET_MS);
  return vietnamTime.getUTCHours() * 60 + vietnamTime.getUTCMinutes();
}

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;

  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}
