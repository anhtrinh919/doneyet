import type { Page } from '@playwright/test';
import { addDaysISO, familyDate } from '../helpers/family-time';

/**
 * Phase-3-only test plumbing. None of the interfaces or screens here exist
 * yet (see spec/phase-3-reminders-and-history/contract.md) — every helper
 * below either computes an expected value independently of the app's own
 * code (never imports src/shared/i18n.ts), or locates a not-yet-built
 * screen with the same class-or-testid hedge e2e/phase2/mark-chore.spec.ts
 * uses for `.chore-card`.
 */

// ---- Dates anchored to the family's real "today", never a hard-coded
// calendar date — src/setup.ts always stamps the isolated server's
// family.createdAt from the real clock (it runs before any test-controlled
// setNow exists), so a literal date will eventually fall before History's
// start date once the real day moves past it. Every phase3 spec derives its
// day(s) from `familyToday()` instead, and sets the fake clock no earlier than
// that (a clock *time* earlier than real time on day0 is fine — History's
// start date is date-level only). ----

/** The family's real calendar date right now (`YYYY-MM-DD`). */
export function familyToday(): string {
  return familyDate(Date.now());
}

/** `date`, `days` calendar days later (or earlier, if negative). */
export function addDays(date: string, days: number): string {
  return addDaysISO(date, days);
}

// ---- Expected alert text — literal copy.md strings (design/copy.md),
// never read from src/shared/i18n.ts. ----

export function reminderText(lang: 'en' | 'vi', emoji: string, chore: string, slot: string): string {
  return lang === 'en'
    ? `⏰ Time for ${emoji} ${chore} (${slot})`
    : `⏰ Đến giờ ${emoji} ${chore} (${slot})`;
}

export function lateText(lang: 'en' | 'vi', emoji: string, chore: string, slot: string): string {
  return lang === 'en'
    ? `⚠️ Still not done: ${emoji} ${chore} (${slot})`
    : `⚠️ Vẫn chưa làm: ${emoji} ${chore} (${slot})`;
}

/** The English `dateLine` format History's older day headings use
 * ("Monday, 28 September" — copy.md), computed with the platform's own
 * Intl support rather than the app's dateLine(). */
export function dateLineEn(dateISO: string): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
  const weekday = dt.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const month = dt.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  return `${weekday}, ${dt.getUTCDate()} ${month}`;
}

/** The "History" button beside the gear on Today — `exact: true` since a
 * test chore or mute-bell name can itself contain "History"
 * (e.g. "Mute alerts for HistoryChore 3ic8r" would otherwise also match). */
export function historyButton(page: Page) {
  return page.getByRole('button', { name: 'History', exact: true });
}

/** One History line for a given chore — hedges the class name the same way
 * mark-chore.spec.ts hedges `.chore-card` against `[data-testid]`, since
 * History's markup does not exist yet. */
export function historyRow(page: Page, choreName: string) {
  return page.locator('.history-row, .history-line, [data-testid="history-row"]').filter({ hasText: choreName });
}

/** The bell button on a Today chore card — aria-label per design.md's
 * Decisions ("Mute alerts for {chore}" / "Turn on alerts for {chore}"). */
export function bellButton(page: Page, choreName: string, muted: boolean) {
  const label = muted ? `Turn on alerts for ${choreName}` : `Mute alerts for ${choreName}`;
  return page.getByRole('button', { name: label, exact: true });
}

/** A chore's alert switch on the Settings screen — accessible name per
 * copy.md's `settings.alertsForChore` ("Alerts for {chore}"). */
export function alertsSwitch(page: Page, choreName: string) {
  return page.getByRole('switch', { name: `Alerts for ${choreName}`, exact: true });
}

/** Opens Settings' "Chore alerts" row, so the per-chore switches show. */
export async function openChoreAlerts(page: Page) {
  const row = page.getByRole('button', { name: /Chore alerts/ });
  if (await row.getAttribute('aria-expanded') === 'false') await row.click();
}
