import { test, expect } from './fixtures';
import { SHARED_BASE_URL } from './helpers/shared-server';
import {
  sharedFamilyKey,
  uniqueName,
  joinAsNewMember,
  pickMember,
  dismissInstallGuideIfShown,
  DOG,
  slotSwitch,
} from './helpers/family';
import { seedDogChore } from './helpers/server';

// Contract gaps with no browser test yet. Each test below targets one BR
// that only has a unit test (or none), by driving the app the way a user
// would in a real browser.

const IPHONE_IOS26_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';
const ZALO_ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.6312.86 Mobile Safari/537.36 Zalo/24.09.01';

// BR-67: any 401 NO_ACCESS mid-session shows the No access screen.

test('BR-67 — flipping a feed switch after the session cookie goes invalid shows No access', async ({
  isolatedServer,
  page,
  context,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const name = uniqueName('CookieGoneSwitch');
  await joinAsNewMember(page, url, familyKey, name);
  await dismissInstallGuideIfShown(page);

  // Sanity: before the cookie goes bad, the No access screen must not exist.
  await expect(page.getByRole('heading', { name: 'DoneYet is for family only' })).toHaveCount(0);

  const cookies = await context.cookies();
  const deviceCookie = cookies.find((c) => c.name === 'toggle_device');
  if (!deviceCookie) throw new Error('toggle_device cookie missing after join');
  await context.addCookies([{ ...deviceCookie, value: 'invalid-device-key-0000000000' }]);

  await slotSwitch(page, DOG, '7:00').click();

  await expect(page.getByRole('heading', { name: 'DoneYet is for family only' })).toBeVisible();
});

test('BR-67 — saving a language change after the session cookie goes invalid shows No access', async ({
  isolatedServer,
  page,
  context,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const name = uniqueName('CookieGoneLang');
  await joinAsNewMember(page, url, familyKey, name);
  await dismissInstallGuideIfShown(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

  // Sanity: before the cookie goes bad, the No access screen must not exist.
  await expect(page.getByRole('heading', { name: 'DoneYet is for family only' })).toHaveCount(0);

  const cookies = await context.cookies();
  const deviceCookie = cookies.find((c) => c.name === 'toggle_device');
  if (!deviceCookie) throw new Error('toggle_device cookie missing after join');
  await context.addCookies([{ ...deviceCookie, value: 'invalid-device-key-1111111111' }]);

  await page.getByRole('button', { name: 'Tiếng Việt' }).click();

  await expect(page.getByRole('heading', { name: 'DoneYet is for family only' })).toBeVisible();
});

// BR-69: an unreachable server shows "Can't reach DoneYet", then the page
// recovers to Today on its own once the server answers again — through its
// own retry timer, not an `online` event or a visibility change.

test("BR-69 — DoneYet recovers to Today on its own once the server answers again, with no online or visibility event", async ({
  page,
}) => {
  const key = sharedFamilyKey();
  const name = uniqueName('Outage');
  await joinAsNewMember(page, '', key, name);
  await dismissInstallGuideIfShown(page);

  // Fail every /api/today while down: a stray refetch (SSE open, other
  // workers' writes) must not use up the outage before the reload.
  let down = true;
  await page.route('**/api/today', async (route) => {
    if (down) {
      // A 502 counts as a network failure per BR-34/BR-69, same as no reply.
      await route.fulfill({ status: 502, body: 'bad gateway' });
    } else {
      await route.continue();
    }
  });

  await page.reload();
  await expect(page.getByRole('heading', { name: "Can't reach DoneYet" })).toBeVisible();
  down = false;

  // No page.evaluate('online') dispatch, no visibilitychange here — only
  // BR-69's own retry timer runs the server's second, successful reply.
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible({ timeout: 10_000 });
});

// BR-50 / BR-68: a language change on one device of a member redraws every
// other open screen of that same member live, over SSE.

test("BR-50/BR-68 — device B's open Settings redraws in Vietnamese when device A (same member) switches language", async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const name = uniqueName('LangSync');
  await joinAsNewMember(page, url, familyKey, name);
  await dismissInstallGuideIfShown(page);

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pickMember(pageB, url, familyKey, name);
  await dismissInstallGuideIfShown(pageB);
  await pageB.getByRole('button', { name: 'Settings' }).click();

  // Before A's switch, device B's Settings screen reads English.
  await expect(pageB.getByRole('heading', { name: 'Settings' })).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Tiếng Việt' }).click();

  // Device B took no action of its own — this only arrives over SSE.
  await expect(pageB.getByRole('heading', { name: 'Cài đặt' })).toBeVisible();

  await contextB.close();
});

// BR-56: on iPhone, both the Today "Install DoneYet first" banner and the
// Settings alerts row reopen the install guide.

test('BR-56 — iPhone Today banner and Settings alerts button both reopen the install guide', async ({
  browser,
}) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: IPHONE_IOS26_UA,
  });
  const page = await context.newPage();
  const name = uniqueName('IphoneReopen');
  await joinAsNewMember(page, '', key, name);

  // The guide auto-shows right after joining (BR-54); dismiss it like a user.
  await expect(page.getByText('Put DoneYet on your home screen')).toBeVisible();
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByText('Put DoneYet on your home screen')).toHaveCount(0);

  // The Today banner's "How to install" reopens it.
  await page.getByRole('button', { name: 'How to install' }).click();
  await expect(page.getByText('Put DoneYet on your home screen')).toBeVisible();
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByText('Put DoneYet on your home screen')).toHaveCount(0);

  // Settings' alerts row button reopens it too.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'How to install' }).click();
  await expect(page.getByText('Put DoneYet on your home screen')).toBeVisible();

  await context.close();
});

// BR-66: an in-app browser shows the "open in real browser" step before the
// install guide, and its "Copy link" puts the family link on the clipboard.

test('BR-66 — an in-app browser shows "Open in Chrome" and Copy link copies the family link', async ({
  browser,
}) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: ZALO_ANDROID_UA,
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const page = await context.newPage();
  const name = uniqueName('ZaloGuide');
  await joinAsNewMember(page, '', key, name);

  await expect(page.getByText('Open in Chrome')).toBeVisible();
  await expect(
    page.getByText("DoneYet installs best from Chrome. Open this app's menu, then open the page in Chrome."),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByRole('button', { name: 'Link copied' })).toBeVisible();

  const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboardText).toBe(`${SHARED_BASE_URL}/join/${key}`);

  await context.close();
});

// BR-59: Android's own install prompt, accepted, closes the guide.

test('BR-59 — accepting the Android install prompt closes the guide', async ({ browser }) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: ANDROID_UA,
  });
  // Playwright's Chromium never fires `beforeinstallprompt` on its own, so
  // emulate Chrome offering install, same technique as install.spec.ts, but
  // with userChoice resolving "accepted" instead of "dismissed".
  await context.addInitScript(() => {
    const fireInstallPrompt = () => {
      const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: string; platform: string }>;
      };
      event.prompt = () => Promise.resolve();
      event.userChoice = Promise.resolve({ outcome: 'accepted', platform: 'web' });
      window.dispatchEvent(event);
    };
    const waitForAppReady = () => {
      if (document.querySelector('#app')?.children.length) {
        fireInstallPrompt();
      } else {
        requestAnimationFrame(waitForAppReady);
      }
    };
    waitForAppReady();
  });
  const page = await context.newPage();
  const name = uniqueName('AndroidAccept');
  await joinAsNewMember(page, '', key, name);

  await expect(page.getByText('Put DoneYet on your home screen')).toBeVisible();
  await page.getByRole('button', { name: 'Install DoneYet' }).click();
  await expect(page.getByText('Put DoneYet on your home screen')).toHaveCount(0);

  await context.close();
});
