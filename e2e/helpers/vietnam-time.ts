// Vietnam runs a fixed UTC+7, no daylight saving (contract, BR data model).
// Plain arithmetic is simpler and more deterministic in a test than trusting
// the host's Intl timezone database.
export const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export function vnDate(utcMs: number): string {
  const d = new Date(utcMs + VN_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Formats as the contract's `H:mm`, e.g. "7:12" or "19:05". No leading zero on the hour. */
export function vnTime(utcMs: number): string {
  const d = new Date(utcMs + VN_OFFSET_MS);
  return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** Builds a UTC ms timestamp for a given Vietnam local date and time. */
export function vnMs(dateISO: string, hour: number, minute = 0): number {
  const [y, m, d] = dateISO.split('-').map(Number);
  return Date.UTC(y, m - 1, d, hour, minute) - VN_OFFSET_MS;
}

export function addDaysISO(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(
    next.getUTCDate(),
  ).padStart(2, '0')}`;
}
