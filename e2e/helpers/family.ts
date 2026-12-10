import type { Page } from '@playwright/test';

/** The shared server's family key, handed down by e2e/global-setup.ts through process.env. */
export function sharedFamilyKey(): string {
  const key = process.env.TOGGLE_E2E_FAMILY_KEY;
  if (!key) throw new Error('TOGGLE_E2E_FAMILY_KEY is not set — did global setup run?');
  return key;
}

/** A name unlikely to collide with another test's on a family every test shares. */
export function uniqueName(label: string): string {
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${label} ${suffix}`.slice(0, 24);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const JOIN_COPY = {
  en: { notListed: "I'm not on the list", addMyName: 'Add my name', yourName: 'Your name', join: 'Join the family' },
  vi: { notListed: 'Tôi chưa có trong danh sách', addMyName: 'Thêm tên tôi', yourName: 'Tên của bạn', join: 'Vào nhà' },
} as const;

/**
 * Joins a fresh member from the join screen — handles both the populated
 * list ("I'm not on the list") and the empty-list ("Add my name") variants,
 * since which one shows depends on whether this is the first member.
 */
export async function joinAsNewMember(
  page: Page,
  baseUrl: string,
  key: string,
  name: string,
  lang: 'en' | 'vi' = 'en',
): Promise<void> {
  const copy = JOIN_COPY[lang];
  await page.goto(`${baseUrl}/join/${key}`);
  const addMyName = page.getByRole('button', { name: copy.addMyName });
  const notListed = page.getByRole('button', { name: copy.notListed });
  await addMyName.or(notListed).first().waitFor();
  if (!(await addMyName.isVisible())) {
    await notListed.click();
  }
  const yourName = page.getByLabel(copy.yourName);
  await yourName.fill(name);
  await page
    .getByRole('button', { name: new RegExp(`^(${escapeRegExp(copy.join)}|${escapeRegExp(copy.addMyName)})$`) })
    .click();
  // Wait for the join to actually finish: the app stays on this form while
  // its post-join GET /api/today is in flight, and only swaps away (to
  // Today, or to offline/no-access) once that settles. Returning earlier
  // lets a caller (e.g. one that then goes offline) race that in-flight
  // request.
  await yourName.waitFor({ state: 'hidden' });
}

/** Picks an existing member by name from the join list. */
export async function pickMember(
  page: Page,
  baseUrl: string,
  key: string,
  name: string,
): Promise<void> {
  await page.goto(`${baseUrl}/join/${key}`);
  const member = page.getByRole('button', { name: new RegExp(`^${escapeRegExp(name)}`) });
  await member.click();
  // Same wait-for-completion as joinAsNewMember. This view never shows the
  // "Your name" field, so wait on the clicked member button itself going
  // away instead of assuming a particular next screen (e.g. a Today
  // heading) — an install guide or other overlay could sit in front of it.
  await member.waitFor({ state: 'hidden' });
}

/** Dismisses the install guide the way a user would, if it's showing. The
 * guide (BR-54) can cover Today right after a join on a phone, before a
 * later page.reload() would otherwise clear it — call this right after
 * joining/picking a member whenever the test then interacts with Today. */
export async function dismissInstallGuideIfShown(page: Page): Promise<void> {
  const notNow = page.getByRole('button', { name: /Not now|Để sau/ });
  if (await notNow.isVisible().catch(() => false)) {
    await notNow.click();
  }
}

/** The seeded chore every phase-1 e2e story marks — see helpers/server.ts's
 * seedDogChore. */
export const DOG = 'Cho chó ăn';

/** Locates a chore slot's switch by its accessible name, `"<chore name>
 * <time>"` (e.g. "Cho chó ăn 7:00"). */
export function slotSwitch(page: Page, choreName: string, time: string) {
  return page.getByRole('switch', { name: `${choreName} ${time}`, exact: true });
}

/** Locates the whole slot row (time, status line, switch) for a chore's
 * slot — use this to scope a status-line assertion ("Not done yet", "Done
 * by you", …) when another slot's row could show the same text. */
export function slotRow(page: Page, choreName: string, time: string) {
  return page.locator('.slot-row').filter({ has: slotSwitch(page, choreName, time) });
}
