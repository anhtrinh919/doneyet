import { test, expect } from './fixtures';
import { dismissInstallGuideIfShown, joinAsNewMember, slotRow, slotSwitch, uniqueName } from './helpers/family';
import { familyMs } from './helpers/family-time';
import { createChore, dailyChoreFields } from './phase2/helpers';

// User story: "As a family member, I can tap a chore on Today or All chores to
// edit it, while its time rows, bell and skip keep their own jobs."

test('tap to edit — the chore name and the card open the editor; a time row marks; the bell mutes', async ({ isolatedServer, page }) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-20', 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  expect((await createChore(page, url, dailyChoreFields({ name: 'Feed fish', note: 'Two pinches' }))).status).toBe(201);
  await page.reload();

  const card = page.locator('.chore-card', { hasText: 'Feed fish' });
  await page.getByRole('button', { name: 'Edit Feed fish' }).click();
  await expect(page.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Feed fish');
  await page.getByRole('button', { name: /Today/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  // A tap on the card's note also opens it.
  await card.getByText('Two pinches').click();
  await expect(page.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  // The time row still marks, and stays on Today.
  await slotRow(page, 'Feed fish', '9:00').click();
  await expect(slotSwitch(page, 'Feed fish', '9:00')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  // The bell still mutes, and stays on Today.
  await card.getByRole('button', { name: 'Mute alerts for Feed fish' }).click();
  await expect(card.getByRole('button', { name: 'Turn on alerts for Feed fish' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
});

test('tap to edit — a member tapping a chore someone else added sees why it does not open', async ({ isolatedServer, page, browser }) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  expect((await createChore(page, url, dailyChoreFields({ name: 'Pay rent' }))).status).toBe(201);

  const context = await browser.newContext();
  const kid = await context.newPage();
  await joinAsNewMember(kid, url, familyKey, uniqueName('Bin'));
  await dismissInstallGuideIfShown(kid);
  await kid.getByRole('button', { name: 'Edit Pay rent' }).click();
  await expect(kid.getByText('Sorry, only the person who added this chore, or a manager, can edit it.')).toBeVisible();
  await expect(kid.getByRole('heading', { name: 'Today' })).toBeVisible();

  // Their own chore opens.
  expect((await createChore(kid, url, dailyChoreFields({ name: 'Make bed' }))).status).toBe(201);
  await kid.reload();
  await kid.getByRole('button', { name: 'Edit Make bed' }).click();
  await expect(kid.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await context.close();
});

test('tap to edit — from All chores, Back returns to All chores, by link and by phone Back', async ({ isolatedServer, page }) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-20', 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  expect((await createChore(page, url, dailyChoreFields({ name: 'Pay rent', schedule: { kind: 'monthly', monthDays: [1] } }))).status).toBe(201);
  await page.reload();

  await page.getByRole('button', { name: 'Today' }).click();
  await expect(page.getByRole('heading', { name: 'All chores' })).toBeVisible();
  // A "not today" card opens too.
  await page.locator('.chore-card', { hasText: 'Pay rent' }).getByText('Not due today').click();
  await expect(page.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await page.getByRole('button', { name: 'All chores' }).click();
  await expect(page.getByRole('heading', { name: 'All chores' })).toBeVisible();

  await page.getByRole('button', { name: 'Edit Pay rent' }).click();
  await expect(page.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'All chores' })).toBeVisible();
});
