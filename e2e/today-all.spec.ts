import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from './helpers/family';
import { familyMs } from './helpers/family-time';
import { createChore, dailyChoreFields } from './phase2/helpers';

// Today has a floating "+" add button; its title switches to All chores; the phone's Back returns to Today.

test('Today — the floating "+" adds a chore, and the title shows every chore', async ({ isolatedServer, page }) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-20', 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  expect((await createChore(page, url, dailyChoreFields({ name: 'Feed fish' }))).status).toBe(201);
  expect((await createChore(page, url, dailyChoreFields({ name: 'Pay rent', schedule: { kind: 'monthly', monthDays: [1] } }))).status).toBe(201);
  expect((await createChore(page, url, dailyChoreFields({ name: 'Walk dog', schedule: { kind: 'weekdays', weekdays: [7] } }))).status).toBe(201);
  await page.reload();

  await expect(page.getByText('Feed fish')).toBeVisible();
  // A chore that isn't daily says how often it repeats; a daily one says nothing.
  await expect(page.locator('.chore-card', { hasText: 'Walk dog' }).locator('.chore-repeat')).toHaveText('Every Sunday');
  await expect(page.locator('.chore-card', { hasText: 'Feed fish' }).locator('.chore-repeat')).toHaveCount(0);
  await expect(page.getByText('Pay rent')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add chore' }).click();
  await expect(page.getByRole('heading', { name: 'New chore' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  // The editor's own back link also returns to Today when opened from Today.
  await page.getByRole('button', { name: 'Add chore' }).click();
  await page.getByRole('button', { name: /Today/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  await page.getByRole('button', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { name: 'All chores' })).toBeVisible();
  const rent = page.locator('.chore-card', { hasText: 'Pay rent' });
  await expect(rent.getByText('9:00 · Not due today')).toBeVisible();
  await expect(rent.locator('.chore-repeat')).toHaveText('Monthly on the 1st');
  await expect(rent.getByRole('switch')).toHaveCount(0);
  await expect(page.getByText('Feed fish')).toBeVisible();

  await page.getByRole('button', { name: 'All chores' }).click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.getByText('Pay rent')).toHaveCount(0);
});

test('phone Back — any inner screen returns to Today', async ({ isolatedServer, page }) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Mai'));
  await dismissInstallGuideIfShown(page);

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /Chores/ }).click();
  await expect(page.getByRole('heading', { name: 'Chores' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  // In-app back to Today leaves no extra step: the next Back leaves DoneYet.
  await page.getByRole('button', { name: 'History' }).click();
  await page.getByRole('button', { name: /Today/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  const before = await page.evaluate(() => history.length);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  expect(await page.evaluate(() => history.state?.inner ?? null)).toBeNull();
  expect(await page.evaluate(() => history.length)).toBe(before);
});
