import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, DOG, slotSwitch, slotRow } from './helpers/family';
import { seedDogChore } from './helpers/server';

// User story: "As a family member on a laptop, I can use DoneYet in a laptop
// browser, so that I can mark feeds from my desk." (runs only under the
// 'laptop' project — see playwright.config.ts.)

test('laptop — given I open the family link on a laptop, I can mark and undo feeds as on a phone', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  await joinAsNewMember(page, url, familyKey, uniqueName('LaptopUser'));
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Done by you')).toBeVisible();

  await slotSwitch(page, DOG, '7:00').click(); // flip back = undo
  await expect(slotRow(page, DOG, '7:00').getByText('Not done yet')).toBeVisible();
});
