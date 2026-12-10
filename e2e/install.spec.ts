import { test, expect } from './fixtures';
import { SHARED_BASE_URL } from './helpers/shared-server';
import { sharedFamilyKey, uniqueName, joinAsNewMember } from './helpers/family';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36';

// User story: "As a family member, I can follow an install guide, so that
// DoneYet opens from my home screen like an app."

test('install guide — given I opened DoneYet in a phone browser, its steps match my phone, iPhone or Android', async ({
  browser,
}) => {
  const key = sharedFamilyKey();

  const iphoneContext = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: IPHONE_UA,
  });
  const iphonePage = await iphoneContext.newPage();
  await joinAsNewMember(iphonePage, '', key, uniqueName('IphoneGuide'));
  await expect(iphonePage.getByText('Put DoneYet on your home screen')).toBeVisible();
  await expect(iphonePage.getByText('Tap ••• next to the address, then Share')).toBeVisible();
  await iphoneContext.close();

  const androidContext = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: ANDROID_UA,
  });
  // Playwright's Chromium never fires `beforeinstallprompt` (BR-59/BR-60
  // need real Chrome's install heuristics), so emulate Chrome offering
  // install: dispatch a synthetic event once the app has rendered its first
  // screen. The app's own listener (registered at module load) captures it
  // via preventDefault + storage, so this must land after app.tsx has run
  // but is safest scheduled from an init script, since joinAsNewMember does
  // its own navigation.
  await androidContext.addInitScript(() => {
    const fireInstallPrompt = () => {
      const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: string; platform: string }>;
      };
      event.prompt = () => Promise.resolve();
      event.userChoice = Promise.resolve({ outcome: 'dismissed', platform: 'web' });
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
  const androidPage = await androidContext.newPage();
  await joinAsNewMember(androidPage, '', key, uniqueName('AndroidGuide'));
  await expect(androidPage.getByText('Put DoneYet on your home screen')).toBeVisible();
  await expect(androidPage.getByRole('button', { name: 'Install DoneYet' })).toBeVisible();
  await expect(
    androidPage.getByText("No button? Tap ⋮ in Chrome, then “Add to home screen”."),
  ).toBeVisible();
  await androidContext.close();
});

test('install — given I installed DoneYet, my home screen shows the name "DoneYet" and the ✓yet? icon', async ({
  page,
}) => {
  const key = sharedFamilyKey();
  await joinAsNewMember(page, '', key, uniqueName('ManifestCheck'));

  const manifestHref = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(manifestHref).toBeTruthy();
  const manifest = await page.evaluate(async (href) => (await fetch(href as string)).json(), manifestHref);

  // The icon's exact pixels are a design asset; what the manifest interface
  // contract commits to is the name and that sized/maskable icons exist.
  expect(manifest.name).toBe('DoneYet');
  expect(manifest.short_name).toBe('DoneYet');
  const sizes = manifest.icons.map((icon: { sizes: string }) => icon.sizes);
  expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  expect(manifest.icons.some((icon: { purpose?: string }) => icon.purpose?.includes('maskable'))).toBe(
    true,
  );
});

test('install — given I open DoneYet from its icon, it loads full screen with no browser bars and no install guide', async ({
  browser,
}) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({
    baseURL: SHARED_BASE_URL,
    viewport: { width: 390, height: 844 },
    userAgent: IPHONE_UA,
  });
  // Emulates opening from the home screen: display-mode reports standalone.
  await context.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    // @ts-expect-error test-only override
    window.matchMedia = (query: string) =>
      query === '(display-mode: standalone)'
        ? ({
            matches: true,
            media: query,
            addListener() {},
            removeListener() {},
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent: () => true,
          } as unknown as MediaQueryList)
        : real(query);
  });
  const page = await context.newPage();
  await joinAsNewMember(page, '', key, uniqueName('StandaloneOpen'));
  await expect(page.getByText('Put DoneYet on your home screen')).toHaveCount(0);
  await context.close();
});
