import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, DOG, slotSwitch, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';
import { addDaysISO, familyMs } from './helpers/family-time';
import { historyButton, historyRow, familyToday } from './phase3/helpers';

// User story: "As a family member, I can change my name, color, or emoji in
// settings, so that the family sees me as I want."

test('settings — given I change my emoji, my past and new marks show the new emoji everywhere', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir, setNow } = isolatedServer;
  seedDogChore(dataDir);
  const name = uniqueName('EmojiChanger');
  // First member of a fresh family defaults to the first color/emoji (BR-11: 🌸).
  await joinAsNewMember(page, url, familyKey, name);
  await dismissInstallGuideIfShown(page);
  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Done by you')).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  // Design's fixed emoji order: 🌸 🐻 🐯 ... — pick the second one, 🐻.
  await page.getByRole('radio', { name: '🐻' }).click();
  await page.getByRole('button', { name: 'Save' }).click();

  // Round 11: Today shows no member emoji, so read the mark the next day in History.
  await setNow(familyMs(addDaysISO(familyToday(), 1), 9, 0));
  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const viewer = uniqueName('EmojiViewer');
  await joinAsNewMember(page2, url, familyKey, viewer);
  await dismissInstallGuideIfShown(page2);
  await historyButton(page2).click();
  // The past morning mark, made under the old emoji, now shows the new one.
  await expect(historyRow(page2, DOG).filter({ hasText: '7:00' })).toContainText('🐻');
  await expect(historyRow(page2, DOG).filter({ hasText: '7:00' })).not.toContainText('🌸');
  await context2.close();
});
