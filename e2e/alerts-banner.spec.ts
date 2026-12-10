import { test, expect } from './fixtures';
import { SHARED_BASE_URL } from './helpers/shared-server';
import { sharedFamilyKey, uniqueName, joinAsNewMember, dismissInstallGuideIfShown, DOG, slotSwitch } from './helpers/family';
import { seedDogChore } from './helpers/server';
import { stubPushManagerSubscribe } from './helpers/push-inbox';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

// User story: "As a family member, I can turn on alerts from a banner, so
// that I hear about feeds without opening DoneYet."

test('alerts banner — given my device has not allowed alerts, opening Today shows a "Turn on alerts" banner', async ({
  page,
}) => {
  const key = sharedFamilyKey();
  await joinAsNewMember(page, '', key, uniqueName('BannerOff'));
  await dismissInstallGuideIfShown(page);
  await expect(page.getByText('Turn on alerts')).toBeVisible();
});

test('alerts banner — given I tap the banner, allowing alerts in the phone\'s prompt hides the banner', async ({
  page,
  context,
  pushInbox,
}) => {
  const key = sharedFamilyKey();
  const name = uniqueName('BannerAllow');
  // Avoids depending on a real, reachable browser push service in a
  // sandboxed test run — the product's own subscribe/save flow still runs.
  await stubPushManagerSubscribe(page, pushInbox, name);
  await joinAsNewMember(page, '', key, name);
  await dismissInstallGuideIfShown(page);
  await expect(page.getByText('Turn on alerts')).toBeVisible();

  const clicked = page.getByRole('button', { name: 'Turn on' }).click();
  // Simulates the member tapping "Allow" in the phone's own permission
  // prompt, which resolves the pending Notification.requestPermission().
  await context.grantPermissions(['notifications'], { origin: SHARED_BASE_URL });
  await clicked;

  await expect(page.getByText('Turn on alerts')).toHaveCount(0);
});

test('alerts banner — given I use an iPhone and DoneYet is not installed, the banner tells me to install DoneYet first', async ({
  browser,
}) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: IPHONE_UA,
  });
  const page = await context.newPage();
  await joinAsNewMember(page, '', key, uniqueName('IphoneNotInstalled'));
  await dismissInstallGuideIfShown(page);

  await expect(page.getByText('Install DoneYet first')).toBeVisible();
  await expect(page.getByRole('button', { name: 'How to install' })).toBeVisible();
  await context.close();
});

// Round 11 bug: a toast covered the "Install DoneYet first" banner.
test('alerts banner — given a toast shows on an iPhone, it covers neither the install banner nor the + button', async ({
  browser,
  isolatedServer,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: IPHONE_UA });
  const page = await context.newPage();
  await joinAsNewMember(page, url, familyKey, uniqueName('ToastBanner'));
  await dismissInstallGuideIfShown(page);
  await expect(page.getByText('Install DoneYet first')).toBeVisible();

  // A real toast: a save that fails.
  await page.route('**/api/marks/**', (route) => route.fulfill({ status: 500, body: '{}' }));
  await slotSwitch(page, DOG, '7:00').click();
  await page.locator('.toast').waitFor();

  const toast = (await page.locator('.toast').boundingBox())!;
  for (const other of ['.alerts-banner', '.add-fab']) {
    const box = (await page.locator(other).boundingBox())!;
    const overlaps = toast.x < box.x + box.width && box.x < toast.x + toast.width
      && toast.y < box.y + box.height && box.y < toast.y + toast.height;
    expect({ other, overlaps }).toEqual({ other, overlaps: false });
  }
  await context.close();
});
