import type { Browser, Page } from '@playwright/test';

import { test, expect } from './fixtures';
import { dismissInstallGuideIfShown, joinAsNewMember, uniqueName } from './helpers/family';
import { getToday } from './phase2/helpers';

// User story: "As someone in one family, when I open another family's
// link, DoneYet asks before this phone leaves my family."

/** Papa owns Smiths on `page`; another phone starts "Nhà Lan". Returns Nhà Lan's join key and a spare invite code. */
async function twoFamilies(page: Page, browser: Browser, url: string, familyKey: string) {
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  const invite = async () => (await (await page.request.post(`${url}/api/invites`)).json()).code as string;
  const lan = await browser.newContext();
  const started = await lan.request.post(`${url}/api/invites/${await invite()}`, {
    data: { familyName: 'Nhà Lan', name: 'Lan', color: '#F4C6D3', emoji: '🌸', language: 'vi' },
  });
  expect(started.status()).toBe(201);
  const { familyKey: lanKey } = await started.json();
  await lan.close();
  return { lanKey: lanKey as string, spareCode: await invite() };
}

test('switch — given I am in Smiths, opening Nhà Lan\'s link asks first, and Stay keeps me in Smiths', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  const { lanKey } = await twoFamilies(page, browser, url, familyKey);

  await page.goto(`${url}/join/${lanKey}`);
  await expect(page.getByRole('heading', { name: 'Switch family?' })).toBeVisible();
  await expect(page.getByText("You're in Smiths. Switch to Nhà Lan? This phone leaves Smiths.")).toBeVisible();
  await page.getByRole('button', { name: 'Stay' }).click();

  await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/app');
  expect((await getToday(page, url)).json.familyName).toBe('Smiths');
});

test('switch — given I am in Smiths, Switch on Nhà Lan\'s link joins Nhà Lan and this phone leaves Smiths', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  const { lanKey } = await twoFamilies(page, browser, url, familyKey);

  await page.goto(`${url}/join/${lanKey}`);
  await page.getByRole('button', { name: 'Switch' }).click();
  await expect(page.getByText('Pick your name to join Nhà Lan.')).toBeVisible();
  await page.getByRole('button', { name: "I'm not on the list" }).click();
  await page.getByLabel('Your name').fill('Papa');
  await page.getByRole('button', { name: 'Join the family' }).click();
  await dismissInstallGuideIfShown(page);
  // Lan started in Vietnamese, so the sample chore is in Vietnamese.
  await expect(page.getByText('Tưới cây')).toBeVisible();

  const today = await getToday(page, url);
  expect(today.json.familyName).toBe('Nhà Lan');
  expect(today.json.members.map((m: { name: string }) => m.name)).toEqual(['Lan', 'Papa']);
  // Opening Smiths's link again asks again: the phone no longer belongs there.
  await page.goto(`${url}/join/${familyKey}`);
  await expect(page.getByText("You're in Nhà Lan. Switch to Smiths? This phone leaves Nhà Lan.")).toBeVisible();
});

test('switch — given I am in Smiths, a new-family link asks first, then Switch shows the start form', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  const { spareCode } = await twoFamilies(page, browser, url, familyKey);

  await page.goto(`${url}/start/${spareCode}`);
  await expect(page.getByText("You're in Smiths. Start a new family? This phone leaves Smiths.")).toBeVisible();
  await page.getByRole('button', { name: 'Switch' }).click();
  await expect(page.getByRole('heading', { name: 'Start your family' })).toBeVisible();
});
