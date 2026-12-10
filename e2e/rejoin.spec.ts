import { test, expect } from './fixtures';
import { joinAsNewMember, pickMember, DOG, slotSwitch, uniqueName, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';

// User story: "As a family member, I can rejoin from the family link, so
// that a new or reset device still counts as me."
// Uses an isolated server: marking a feed here must not collide with any
// other test marking the shared server's morning/evening slot for today.

test('rejoin — given my device lost its data, reopening the link and picking my name shows my past marks as mine', async ({
  isolatedServer,
  page,
  context,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const name = uniqueName('Rejoin');
  await joinAsNewMember(page, url, familyKey, name);
  await dismissInstallGuideIfShown(page);
  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Done by you')).toBeVisible();

  // The device "loses its data": its toggle_device cookie is gone.
  // Leave first: a Today refresh still in flight would set the cookie again.
  await page.goto('about:blank');
  await context.clearCookies();
  await pickMember(page, url, familyKey, name);

  await expect(page.getByText('Done by you')).toBeVisible();
});

test('rejoin — given I pick my name on a second device, marking a feed there records it as me', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const name = uniqueName('SecondDevice');
  await joinAsNewMember(page, url, familyKey, name);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  await pickMember(page2, url, familyKey, name);
  await dismissInstallGuideIfShown(page2);
  await slotSwitch(page2, DOG, '19:00').click();
  await expect(page2.getByText('Done by you')).toBeVisible();

  // The first device belongs to the same member, so it should see the mark
  // as its own too, not as "fed by <name>" from someone else.
  await page.reload();
  await expect(page.getByText('Done by you')).toBeVisible();

  await context2.close();
});
