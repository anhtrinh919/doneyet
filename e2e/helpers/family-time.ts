// The e2e families run in Asia/Ho_Chi_Minh (playwright.config.ts pins TZ and
// the browser zone): a fixed UTC+7 with no daylight saving. Plain arithmetic
// is simpler and more deterministic in a test than the host's Intl database.
export const FAMILY_OFFSET_MS = 7 * 60 * 60 * 1000;

export function familyDate(utcMs: number): string {
  const d = new Date(utcMs + FAMILY_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Formats as the contract's `H:mm`, e.g. "7:12" or "19:05". No leading zero on the hour. */
export function familyTime(utcMs: number): string {
  const d = new Date(utcMs + FAMILY_OFFSET_MS);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** Builds a UTC ms timestamp for a given family-local date and time. */
export function familyMs(dateISO: string, hour: number, minute = 0): number {
  const [y, m, d] = dateISO.split('-').map(Number);
  return Date.UTC(y, m - 1, d, hour, minute) - FAMILY_OFFSET_MS;
}

export function addDaysISO(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(
    next.getUTCDate(),
  ).padStart(2, '0')}`;
}
