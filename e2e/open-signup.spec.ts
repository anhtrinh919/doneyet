import { test, expect } from './fixtures';
import { dismissInstallGuideIfShown, joinAsNewMember, uniqueName } from './helpers/family';
import { startIsolatedServer, type IsolatedServer } from './helpers/server';
import { getToday } from './phase2/helpers';

// User story: "As a stranger, I can start my own family on DoneYet in one
// minute, with no invite, when this server lets anyone sign up."

async function openServer(use: (server: IsolatedServer) => Promise<void>) {
  const server = await startIsolatedServer({ env: { TOGGLE_OPEN_SIGNUP: '1' } });
  try {
    await use(server);
  } finally {
    server.stop();
  }
}

test('open sign-up — given a stranger opens /start, they name the family and themself and land on Today with the sample chore', async ({ page }) => {
  await openServer(async ({ url }) => {
    await page.goto(`${url}/start`);
    await expect(page.getByRole('heading', { name: 'Start your family' })).toBeVisible();
    await page.getByLabel('Family name').fill('The Smiths');
    await page.getByLabel('Your name').fill('Sam');
    await page.getByRole('button', { name: 'Start family' }).click();
    await dismissInstallGuideIfShown(page);
    await expect(page.getByText('Water the plants')).toBeVisible();

    const today = await getToday(page, url);
    expect(today.json.familyName).toBe('The Smiths');
    expect(today.json.me.role).toBe('manager');
    expect(today.json.members.map((m: { name: string }) => m.name)).toEqual(['Sam']);
  });
});

test('open sign-up — given a used link, the stranger can start a new family from it', async ({ page, browser }) => {
  await openServer(async ({ url, familyKey }) => {
    await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
    const { code } = await (await page.request.post(`${url}/api/invites`)).json();
    const starter = await browser.newContext();
    const used = await starter.request.post(`${url}/api/invites/${code}`, {
      data: { familyName: 'Nhà Hà', name: 'Hà', color: '#F4C6D3', emoji: '🌸', language: 'vi' },
    });
    expect(used.status()).toBe(201);
    await starter.close();

    const stranger = await browser.newContext();
    const phone = await stranger.newPage();
    await phone.goto(`${url}/start/${code}`);
    await expect(phone.getByRole('heading', { name: 'This link was already used' })).toBeVisible();
    await phone.getByRole('link', { name: 'Start a new family' }).click();
    await expect(phone.getByRole('heading', { name: 'Start your family' })).toBeVisible();
    await expect(phone).toHaveURL(`${url}/start`);

    // No family and no link: No access offers the same way in.
    const lost = await stranger.newPage();
    await lost.goto(`${url}/app`);
    await expect(lost.getByText('DoneYet is for family only')).toBeVisible();
    // Anyone may start a family, so the invite form would only send them to an email they don't need.
    await expect(lost.getByText('No family on DoneYet yet?')).toHaveCount(0);
    await expect(lost.getByLabel('Email')).toHaveCount(0);
    await lost.getByRole('link', { name: 'Start a new family' }).click();
    await expect(lost.getByRole('heading', { name: 'Start your family' })).toBeVisible();
    await stranger.close();
  });
});

test('open sign-up — given a phone already in a family, /start asks before leaving it', async ({ page }) => {
  await openServer(async ({ url, familyKey }) => {
    await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
    await dismissInstallGuideIfShown(page);
    await page.goto(`${url}/start`);
    await expect(page.getByRole('heading', { name: 'Switch family?' })).toBeVisible();
    await expect(page.getByText(/Start a new family\? This phone leaves Smiths\./)).toBeVisible();
    await page.getByRole('button', { name: 'Switch' }).click();
    await expect(page.getByRole('heading', { name: 'Start your family' })).toBeVisible();
  });
});

test('open sign-up off — /start says new families need an invite, and No access offers no new family', async ({ isolatedServer, page }) => {
  const { url } = isolatedServer;
  await page.goto(`${url}/start`);
  await expect(page.getByRole('heading', { name: 'New families need an invite' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start a new family' })).toHaveCount(0);

  await page.goto(`${url}/app`);
  await expect(page.getByText('DoneYet is for family only')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start a new family' })).toHaveCount(0);
  await expect(page.getByText('No family on DoneYet yet?')).toBeVisible();
});

test('open sign-up — given a visitor already started five families this hour, the form says to try again later', async ({ page, request }) => {
  await openServer(async ({ url }) => {
    for (let i = 0; i < 5; i++) {
      const made = await request.post(`${url}/api/families`, {
        data: { familyName: `Fam ${i}`, name: 'Sam', color: '#F4C6D3', emoji: '🌸', language: 'en' },
      });
      expect(made.status()).toBe(201);
    }
    await page.goto(`${url}/start`);
    await page.getByLabel('Family name').fill('One too many');
    await page.getByLabel('Your name').fill('Sam');
    await page.getByRole('button', { name: 'Start family' }).click();
    await expect(page.getByText('Too many families started from here. Try again in an hour.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start family' })).toBeEnabled();
  });
});

test('open sign-up — given 60 families started this hour, the form says lots of families are starting and to try in a few minutes', async ({ page, request }) => {
  const server = await startIsolatedServer({ env: { TOGGLE_OPEN_SIGNUP: '1', TOGGLE_VISITOR_HEADER: 'x-real-ip' } });
  try {
    const { url } = server;
    // Each family comes from its own visitor address, so only the site-wide ceiling can stop the next one.
    for (let i = 0; i < 60; i++) {
      const made = await request.post(`${url}/api/families`, {
        headers: { 'X-Real-IP': `198.51.100.${i}` },
        data: { familyName: `Fam ${i}`, name: 'Sam', color: '#F4C6D3', emoji: '🌸', language: 'en' },
      });
      expect(made.status()).toBe(201);
    }
    await page.goto(`${url}/start`);
    await page.getByLabel('Family name').fill('One too many');
    await page.getByLabel('Your name').fill('Sam');
    const button = page.getByRole('button', { name: 'Start family' });
    await button.click();
    const busy = page.getByText('Lots of new families right now. Try again in a few minutes.');
    await expect(busy).toBeVisible();
    // The line sits under the button.
    expect((await busy.boundingBox())!.y).toBeGreaterThan((await button.boundingBox())!.y);
    await expect(button).toBeEnabled();
  } finally {
    server.stop();
  }
});

// A family name can be 40 characters. At 375px wide it wraps to two lines at most, is never cut, and the header still fits.
for (const [language, name] of [['en', 'The Montgomery Fitzgerald Family'], ['vi', 'Nhà Nguyễn Thị Thanh Hương Hà Nội'], ['vi', 'Gia đình Nguyễn Trần Thanh Hương Hà Nội'], ['en', 'The Wilsons'], ['en', 'WWWWWWWWWWWW']] as const) {
  test(`today header — a long family name (${name.length} characters, ${language}) wraps to two lines at 375px, uncut`, async ({ page }) => {
    await openServer(async ({ url }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      const made = await page.request.post(`${url}/api/families`, {
        data: { familyName: name, name: 'Sam', color: '#F4C6D3', emoji: '🌸', language },
      });
      expect(made.status()).toBe(201);
      await page.goto(`${url}/app`);
      const family = page.locator('.hero-family');
      await expect(family).toHaveText(name);

      const lines = await family.evaluate((el) => {
        const style = getComputedStyle(el);
        return (el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight);
      });
      expect(lines).toBeLessThanOrEqual(2);
      const cut = await family.evaluate((el) => ({
        ellipsis: getComputedStyle(el).textOverflow === 'ellipsis',
        hidden: el.scrollWidth > el.clientWidth || getComputedStyle(el).overflow === 'hidden',
      }));
      expect(cut).toEqual({ ellipsis: false, hidden: false });
      // Both icon buttons stay inside the 375px screen.
      for (const button of await page.locator('.header-buttons .gear-button').all()) {
        const rect = (await button.boundingBox())!;
        expect(rect.x + rect.width).toBeLessThanOrEqual(375);
      }
    });
  });
}
