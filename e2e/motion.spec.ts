import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown, DOG, slotSwitch } from './helpers/family';
import { seedDogChore } from './helpers/server';

// I-11: no OS tap box on buttons, and motion on screens, cards, sheets and toasts.

/** An element's transform once any running motion on it has finished. */
const settledTransform = (locator: import('@playwright/test').Locator) => locator.evaluate(async (el) => {
  await Promise.all(el.getAnimations().map((animation) => animation.finished));
  return getComputedStyle(el).transform;
});

const animationOf = (page: import('@playwright/test').Page, selector: string) =>
  page.locator(selector).first().evaluate((el) => getComputedStyle(el).animationName);

test('motion — buttons have no tap box, and screens, cards, sheets and toasts animate in', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  await joinAsNewMember(page, url, familyKey, uniqueName('Motion'));
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  const highlight = await slotSwitch(page, DOG, '7:00').evaluate(
    (el) => getComputedStyle(el).getPropertyValue('-webkit-tap-highlight-color'),
  );
  expect(highlight).toBe('rgba(0, 0, 0, 0)');
  expect(await animationOf(page, '.screen')).toBe('screen-enter');
  expect(await animationOf(page, '.chore-card')).toBe('card-enter');

  await dismissInstallGuideIfShown(page);
  // A real toast: a save that fails.
  await page.route('**/api/marks/**', (route) => route.fulfill({ status: 500, body: '{}' }));
  await slotSwitch(page, DOG, '7:00').click();
  await page.locator('.toast').waitFor();
  expect(await animationOf(page, '.toast')).toBe('toast-enter');
  await page.unroute('**/api/marks/**');

  // A real sheet: the family link reset confirm, which the first member (a manager) can open.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByText('Family', { exact: true }).click();
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.locator('.sheet').waitFor();
  expect(await animationOf(page, '.sheet')).toBe('install-guide-enter');
  expect(await animationOf(page, '.sheet-backdrop')).toBe('fade-in');

  // Pressing the full-screen backdrop must not shrink it and show the page edges.
  const box = (await page.locator('.sheet-backdrop').boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  expect(await settledTransform(page.locator('.sheet-backdrop'))).toBe('none');
  await page.mouse.up();
});

test('motion — reduced motion turns every animation off', async ({ isolatedServer, page }) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await joinAsNewMember(page, url, familyKey, uniqueName('Still'));
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await dismissInstallGuideIfShown(page);
  expect(await animationOf(page, '.screen')).toBe('none');
  expect(await animationOf(page, '.chore-card')).toBe('none');
  const button = page.getByRole('button', { name: 'Settings' });
  const box = (await button.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  expect(await settledTransform(button)).toBe('none');
  await page.mouse.up();
});
