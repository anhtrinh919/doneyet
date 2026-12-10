import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from './helpers/family';
import { familyMs } from './helpers/family-time';

// A chore that is not every day can drop its time and become "All day".

test('editor — removing the last time of a weekly chore makes it all day; every day still needs a time', async ({ isolatedServer, page }) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-27', 9, 0)); // a Sunday
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  await page.getByRole('button', { name: 'Add chore' }).click();
  await page.locator('#chore-name').fill('Mop floor');
  await page.getByRole('button', { name: 'Some weekdays' }).click();
  await page.getByRole('button', { name: 'Sun', exact: true }).click();
  await page.getByRole('button', { name: 'Remove 07:00' }).click();
  await expect(page.locator('.time-chip.all-day')).toHaveText('All day');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.locator('.slot-time')).toHaveText('All day');

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /Chores/ }).click();
  await expect(page.getByText('Every Sunday · All day')).toBeVisible();
  await page.getByRole('button', { name: /Mop floor/ }).click();
  await expect(page.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await expect(page.locator('.time-chip.all-day')).toHaveText('All day');

  // Every day hides the all-day chip and refuses to save without a time.
  await page.getByRole('button', { name: 'Every day' }).click();
  await expect(page.locator('.time-chip.all-day')).toHaveCount(0);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Add at least one time.')).toBeVisible();

  // "Count from last done" shows only for Every few….
  await expect(page.getByRole('switch', { name: 'Count from last done' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Every few…' }).click();
  // No time is fine again (all day), so the error goes.
  await expect(page.getByText('Add at least one time.')).toHaveCount(0);
  await expect(page.getByRole('switch', { name: 'Count from last done' })).toHaveAttribute('aria-checked', 'false');
});

test('editor — tapping the unit word picks days, weeks, or months', async ({ isolatedServer, page }) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-27', 9, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  await page.getByRole('button', { name: 'Add chore' }).click();
  await page.locator('#chore-name').fill('Wash car');
  await page.getByRole('button', { name: 'Every few…' }).click();
  await page.getByRole('button', { name: '+', exact: true }).click();
  // One picker on the unit word, no row of unit buttons.
  await expect(page.getByRole('button', { name: 'weeks', exact: true })).toHaveCount(0);
  const unit = page.getByRole('combobox', { name: 'Repeat unit' });
  await expect(unit).toHaveValue('day');
  await unit.selectOption('week');
  await page.getByRole('button', { name: 'Save' }).click();

  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /Chores/ }).click();
  await expect(page.getByText(/Every 2 weeks/)).toBeVisible();
});
