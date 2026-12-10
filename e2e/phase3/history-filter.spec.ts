import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { addDaysISO, familyMs } from '../helpers/family-time';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { dateLineEn, historyButton, historyRow, familyToday } from './helpers';

// User story: "As a family member, I can filter History to one chore, so
// that I can check that chore quickly."

async function setupFilterFamily(
  page: Page,
  url: string,
  familyKey: string,
  setNow: (ms: number) => Promise<void>,
): Promise<{ day0: string; dailyName: string; everyOtherName: string }> {
  const day0 = familyToday(); // clock set before the first join
  await setNow(familyMs(day0, 6, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const dailyName = uniqueName('EveryDayChore');
  const everyOtherName = uniqueName('EveryOtherChore');
  await createChore(page, url, dailyChoreFields({ name: dailyName, slots: [{ time: '07:00' }] }));
  await createChore(page, url, dailyChoreFields({
    name: everyOtherName,
    slots: [{ time: '08:00' }],
    schedule: { kind: 'everyN', n: 2, unit: 'day' },
  }));

  // day0 (due both), day0+1 (daily only — the other isn't due), day0+2 (due
  // both) are now past days once "today" jumps to day0+3.
  await setNow(familyMs(addDaysISO(day0, 3), 6, 0));

  await page.reload();
  await historyButton(page).click();
  await expect(page.getByText(everyOtherName, { exact: true }).first()).toBeVisible({ timeout: 5000 }); // the filter chip is up

  return { day0, dailyName, everyOtherName };
}

test('family member — given I pick one chore in the filter at the top, when History shows, only that chore\'s lines show, and days it was not due are hidden', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const { day0, dailyName, everyOtherName } = await setupFilterFamily(page, url, familyKey, setNow);
  const hiddenDay = addDaysISO(day0, 1); // the everyOther chore isn't due this day

  await page.getByRole('button', { name: everyOtherName, exact: true }).click(); // WHEN: I pick one chore in the filter

  await expect(historyRow(page, everyOtherName).first()).toBeVisible({ timeout: 5000 }); // THEN: only that chore's lines show
  await expect(historyRow(page, dailyName)).toHaveCount(0);
  await expect(page.getByText(dateLineEn(hiddenDay), { exact: true })).toHaveCount(0); // and days it was not due are hidden
});

test('family member — given I pick "All", when History shows, then every chore\'s lines show again', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const { day0, dailyName, everyOtherName } = await setupFilterFamily(page, url, familyKey, setNow);
  const hiddenDay = addDaysISO(day0, 1);

  await page.getByRole('button', { name: everyOtherName, exact: true }).click(); // GIVEN: filtered to one chore
  await expect(historyRow(page, dailyName)).toHaveCount(0);

  await page.getByRole('button', { name: 'All', exact: true }).click(); // WHEN: I pick "All"

  await expect(historyRow(page, dailyName).first()).toBeVisible({ timeout: 5000 }); // THEN: every chore's lines show again
  await expect(historyRow(page, everyOtherName).first()).toBeVisible();
  await expect(page.getByText(dateLineEn(hiddenDay), { exact: true })).toBeVisible(); // the previously hidden day reappears
});
