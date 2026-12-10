import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';

// User story: "As a family member, I can share the family link from
// Settings, so that a new person can join."

test('family member — given I open Settings, tapping Share opens my phone\'s share sheet with the family link', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;

  // Stub navigator.share before the app ever loads, so its own Share button
  // (once built) hands its data to something we can inspect, the way a
  // phone's real share sheet would receive it.
  await page.addInitScript(() => {
    (window as unknown as { __shareCalls: unknown[] }).__shareCalls = [];
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data: unknown) => {
        (window as unknown as { __shareCalls: unknown[] }).__shareCalls.push(data);
        return Promise.resolve();
      },
    });
  });

  await joinAsNewMember(page, url, familyKey, uniqueName('Sharer'));
  await dismissInstallGuideIfShown(page);

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText('Invite', { exact: true })).toBeVisible({ timeout: 5000 }); // GIVEN: the Invite section exists

  await page.getByRole('button', { name: 'Share family link' }).click({ timeout: 5000 });

  const calls = await page.evaluate(() => (window as unknown as { __shareCalls: { url?: string }[] }).__shareCalls);
  expect(calls.length).toBe(1);
  expect(calls[0]?.url).toContain(familyKey);
});
