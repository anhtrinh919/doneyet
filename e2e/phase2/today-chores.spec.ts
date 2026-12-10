import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { createChore, dailyChoreFields, getToday } from './helpers';

// User story: "As a family member, I see every chore due today on one
// screen, so that I know what is left."

test('family member — given three chores are due today, Today shows one card per chore sorted by earliest time', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const late = uniqueName('Zebra');
  const early = uniqueName('Alpha');
  const mid = uniqueName('Mango');
  const createdLate = await createChore(page, url, dailyChoreFields({ name: late, slots: [{ time: '15:00' }] }));
  expect(createdLate.status).toBe(201); // GIVEN: three chores due today
  const createdEarly = await createChore(page, url, dailyChoreFields({ name: early, slots: [{ time: '07:00' }] }));
  const createdMid = await createChore(page, url, dailyChoreFields({ name: mid, slots: [{ time: '11:00' }] }));
  expect(createdEarly.status).toBe(201);
  expect(createdMid.status).toBe(201);

  await page.reload();
  await expect(page.getByText(early)).toBeVisible({ timeout: 5000 });
  await expect(page.getByText(mid)).toBeVisible({ timeout: 5000 });
  await expect(page.getByText(late)).toBeVisible({ timeout: 5000 });

  const names = await page.locator('.chore-card, [data-testid="chore-card"]').allTextContents();
  const earlyIndex = names.findIndex((n) => n.includes(early));
  const midIndex = names.findIndex((n) => n.includes(mid));
  const lateIndex = names.findIndex((n) => n.includes(late));
  expect(earlyIndex).toBeGreaterThanOrEqual(0);
  expect(earlyIndex).toBeLessThan(midIndex);
  expect(midIndex).toBeLessThan(lateIndex);
});

test('family member — given a chore has slots at 7:00 and 19:00, its card shows each slot\'s time', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const name = uniqueName('TwoSlots');
  const created = await createChore(
    page,
    url,
    dailyChoreFields({ name, slots: [{ time: '07:00' }, { time: '19:00' }] }),
  );
  expect(created.status).toBe(201); // GIVEN: chore exists

  await page.reload();
  const card = page.locator('.chore-card, [data-testid="chore-card"]').filter({ hasText: name });
  await expect(card.getByText('7:00')).toBeVisible({ timeout: 5000 });
  await expect(card.getByText('19:00')).toBeVisible({ timeout: 5000 });
});

test('family member — given I am not a manager, opening Settings shows Chores but no Family controls', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;
  // The first joiner becomes the owner/manager (contract); a second joiner
  // is a plain member with no promotion.
  const contextOwner = await page.context().browser()!.newContext();
  const ownerPage = await contextOwner.newPage();
  await joinAsNewMember(ownerPage, url, familyKey, uniqueName('Papa'));
  await contextOwner.close();

  await joinAsNewMember(page, url, familyKey, uniqueName('PlainMember'));
  await dismissInstallGuideIfShown(page);

  const today = await getToday(page, url);
  expect(today.json.me?.role).toBe('member'); // GIVEN: I am not a manager

  await page.getByRole('button', { name: 'Settings' }).click();
  // Anyone can add chores, so members see Chores; Family stays with managers.
  await expect(page.getByRole('button', { name: /^Family\b/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Chores\b/ })).toBeVisible();
});
