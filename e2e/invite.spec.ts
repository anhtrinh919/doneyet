import { test, expect } from './fixtures';
import { dismissInstallGuideIfShown, joinAsNewMember, uniqueName } from './helpers/family';
import { getToday } from './phase2/helpers';

// User story: "As Smiths's owner, I can send a one-time link, so that
// another family starts its own DoneYet without seeing ours."

test('invite — given I make a new-family link, a new phone starts its own family with the sample chore', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  // The first joiner owns Smiths.
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /^Developer\b/ }).click();
  await page.getByRole('button', { name: 'Make link' }).click();
  await expect(page.getByText('New-family link ready')).toBeVisible();
  const link = (await page.locator('.link-box').last().textContent()) ?? '';
  const code = link.match(/\/start\/([A-Za-z0-9_-]+)$/)?.[1];
  expect(code).toBeTruthy();

  const context2 = await browser.newContext();
  const phone = await context2.newPage();
  await phone.goto(`${url}/start/${code}`);
  await expect(phone.getByRole('heading', { name: 'Start your family' })).toBeVisible();
  await phone.getByLabel('Family name').fill('Nhà Lan');
  await phone.getByLabel('Your name').fill('Lan');
  await phone.getByRole('button', { name: 'Start family' }).click();
  await dismissInstallGuideIfShown(phone);
  await expect(phone.getByText('Water the plants')).toBeVisible();

  const today = await getToday(phone, url);
  expect(today.json.familyName).toBe('Nhà Lan');
  expect(today.json.me.role).toBe('manager');
  expect(today.json.ownerMemberId).toBe(today.json.me.memberId);
  expect(today.json.members.map((m: { name: string }) => m.name)).toEqual(['Lan']);
  expect(today.json.chores.map((c: { name: string; emoji: string }) => [c.name, c.emoji])).toEqual([['Water the plants', '🪴']]);
  await context2.close();
});

test('invite — given a link was already used, opening it again says so, and a made-up link says it does not work', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  const made = await page.request.post(`${url}/api/invites`);
  expect(made.status()).toBe(201);
  const { code } = await made.json();
  // Another phone uses the link.
  const starter = await browser.newContext();
  const used = await starter.request.post(`${url}/api/invites/${code}`, {
    data: { familyName: 'Nhà Hà', name: 'Hà', color: '#F4C6D3', emoji: '🌸', language: 'vi' },
  });
  expect(used.status()).toBe(201);
  await starter.close();

  const context2 = await browser.newContext();
  const phone = await context2.newPage();
  await phone.goto(`${url}/start/${code}`);
  await expect(phone.getByRole('heading', { name: 'This link was already used' })).toBeVisible();
  await expect(phone.getByText('Each new-family link works once. Ask for a new one.')).toBeVisible();

  await phone.goto(`${url}/start/not-a-real-code`);
  await expect(phone.getByRole('heading', { name: "This link doesn't work" })).toBeVisible();
  await context2.close();
});
