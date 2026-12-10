import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, DOG, slotSwitch, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';

// User story: "As a family member, I can see other members' taps live, so
// that my open screen is never stale."

test('live — given Today is open on my phone, another member marking a feed shows it without a refresh', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const viewer = uniqueName('LiveViewer');
  await joinAsNewMember(page, url, familyKey, viewer);
  await expect(page.getByText('Not done yet').first()).toBeVisible();

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const marker = uniqueName('LiveMarker');
  await joinAsNewMember(page2, url, familyKey, marker);
  await dismissInstallGuideIfShown(page2);
  await slotSwitch(page2, DOG, '7:00').click();
  await expect(page2.getByText('Done by you')).toBeVisible();

  // No reload on `page` — this must arrive live over the SSE stream.
  await expect(page.getByText(`Done by ${marker}`)).toBeVisible();
  await context2.close();
});

test('live — given DoneYet was in the background, bringing it back shows the current state at once', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const viewer = uniqueName('BgViewer');
  await joinAsNewMember(page, url, familyKey, viewer);

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const marker = uniqueName('BgMarker');
  await joinAsNewMember(page2, url, familyKey, marker);
  await dismissInstallGuideIfShown(page2);
  await slotSwitch(page2, DOG, '19:00').click();
  await expect(page2.getByText('Done by you')).toBeVisible();
  await context2.close();

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await expect(page.getByText(`Done by ${marker}`)).toBeVisible();
});
