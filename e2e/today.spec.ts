import { test, expect } from './fixtures';
import { sharedFamilyKey, uniqueName, joinAsNewMember, DOG, slotSwitch, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';
import { familyMs, addDaysISO } from './helpers/family-time';

// User story: "As a family member, I can see today's two feeds when I open
// DoneYet, so that I know without asking."

test('today — given I open Today, it shows the dog above the 7:00 and 19:00 feeds', async ({
  page,
}) => {
  const key = sharedFamilyKey();
  await joinAsNewMember(page, '', key, uniqueName('TodayLoads'));
  await expect(page.getByText('🐕')).toBeVisible();
  await expect(page.getByText(DOG)).toBeVisible();
  await expect(page.getByText('7:00', { exact: true })).toBeVisible();
  await expect(page.getByText('19:00', { exact: true })).toBeVisible();
});

test('today — given another member marked the morning feed, opening Today shows who fed the dog and when', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const marker = uniqueName('Marker');
  await joinAsNewMember(page, url, familyKey, marker);
  await dismissInstallGuideIfShown(page);
  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Done by you')).toBeVisible();

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const viewer = uniqueName('Viewer');
  await joinAsNewMember(page2, url, familyKey, viewer);
  await expect(page2.getByText(`Done by ${marker}`)).toBeVisible();
  await expect(page2.getByText(/at \d{1,2}:\d{2}/)).toBeVisible();
  await context2.close();
});

test('today — given yesterday\'s feeds were marked, when it turns 00:00, Today shows both feeds not done', async ({
  isolatedServer,
  page,
}) => {
  const { familyKey, url, setNow, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const day0 = '2026-01-10';
  await joinAsNewMember(page, url, familyKey, uniqueName('Rollover'));

  await setNow(familyMs(day0, 8, 0));
  await page.reload();
  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Done by you').first()).toBeVisible();

  await setNow(familyMs(day0, 19, 0));
  await page.reload();
  await slotSwitch(page, DOG, '19:00').click();
  await expect(page.getByText('Done by you')).toHaveCount(2);

  await setNow(familyMs(addDaysISO(day0, 1), 0, 5));
  await page.reload();

  await expect(page.getByText('Not done yet')).toHaveCount(2);
});
