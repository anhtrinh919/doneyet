import { test, expect } from './fixtures';
import { dismissInstallGuideIfShown, joinAsNewMember, uniqueName } from './helpers/family';
import { seedInviteRequests, startIsolatedServer } from './helpers/server';

// User story: "As a stranger, I can ask for an invite from the landing page or
// the family-only screen, so that the owner can send me a new-family link."

test('invite requests — given strangers ask on both forms, the owner sees both in Developer and removes one', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;

  const stranger = await browser.newContext();
  const landing = await stranger.newPage();
  await landing.goto(`${url}/`);
  await landing.getByRole('link', { name: 'Ask for an invite' }).click();
  await landing.getByLabel('Your name').fill('Linh Tran');
  await landing.getByLabel('Email').fill('linh@example.com');
  await landing.getByRole('button', { name: 'Send request' }).click();
  await expect(landing.getByRole('heading', { name: 'Thanks, Linh' })).toBeVisible();
  await expect(landing.getByText('linh@example.com')).toBeVisible();
  await expect(landing.getByText('Not there in a few minutes? Check your Spam or Updates folder.')).toBeVisible();

  const app = await stranger.newPage();
  await app.goto(`${url}/app`);
  await expect(app.getByText('DoneYet is for family only')).toBeVisible();
  await app.getByLabel('Your name').fill('Nam Le');
  await app.getByLabel('Email').fill('Nam@Example.com');
  await app.getByRole('button', { name: 'Send request' }).click();
  await expect(app.getByRole('heading', { name: 'Thanks, Nam' })).toBeVisible();
  await expect(app.getByText('Not there in a few minutes? Check your Spam or Updates folder.')).toBeVisible();
  await expect(app.getByRole('link', { name: 'What is DoneYet?' })).toHaveCount(0);
  await stranger.close();

  // The first joiner owns the first family, so the requests are theirs.
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /^Developer\b/ }).click();
  const list = page.getByLabel('Asked for an invite');
  // Closed until tapped.
  await expect(list.locator('.request-row')).toHaveCount(0);
  await list.getByRole('button', { name: /Asked for an invite/ }).click();
  await expect(list.locator('.request-row')).toHaveCount(2);
  // Newest first; emails are kept in lower case.
  await expect(list.locator('.request-row .row-title')).toHaveText(['Nam Le', 'Linh Tran']);
  await expect(list.getByRole('link', { name: 'nam@example.com' })).toBeVisible();

  await list.locator('.request-row', { hasText: 'Linh Tran' }).getByRole('button', { name: 'Remove' }).click();
  await expect(list.locator('.request-row .row-title')).toHaveText(['Nam Le']);
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /^Developer\b/ }).click();
  await page.getByRole('button', { name: /Asked for an invite/ }).click();
  await expect(page.getByLabel('Asked for an invite').locator('.request-row .row-title')).toHaveText(['Nam Le']);
});

test('invite requests — given scripts are off, the landing form still sends and shows thanks', async ({
  isolatedServer,
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(`${isolatedServer.url}/#ask`);
  await page.getByLabel('Your name').fill('Hoa');
  await page.getByLabel('Email').fill('hoa@example.com');
  // Playwright's click waits on page scripts to check the button is still; Enter sends the same form.
  await page.getByLabel('Email').press('Enter');
  await expect(page).toHaveURL(/\/#asked$/);
  await expect(page.getByRole('heading', { name: /^Thanks/ })).toBeVisible();
  await expect(page.getByText('Not there in a few minutes? Check your Spam or Updates folder.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send request' })).toBeHidden();
  await context.close();
});

test('invite requests — given two requests wait, the owner opens the list and sends one a link', async ({ page }) => {
  // Mail "sends" to the server log, so Send link works with no network.
  const server = await startIsolatedServer({ env: { TOGGLE_FAKE_MAIL: '1' } });
  try {
    seedInviteRequests(server.dataDir, [{ name: 'Linh Tran', email: 'linh@example.com' }, { name: 'Nam Le', email: 'nam@example.com' }]);
    await joinAsNewMember(page, server.url, server.familyKey, uniqueName('Papa'));
    await dismissInstallGuideIfShown(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('button', { name: /^Developer\b/ })).toContainText('2 invite requests waiting');
    await page.getByRole('button', { name: /^Developer\b/ }).click();
    await expect(page.getByRole('heading', { name: 'Developer' })).toBeVisible();
    await expect(page.locator('.dev-stat')).toHaveText(['0Sent automatically', '100Left of 100', '0Sent by hand', '2Waiting']);

    const list = page.getByLabel('Asked for an invite');
    const toggle = list.getByRole('button', { name: /Asked for an invite/ });
    await expect(toggle).toContainText('2 waiting');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(list.locator('.request-row .row-title')).toHaveText(['Nam Le', 'Linh Tran']);

    await list.locator('.request-row', { hasText: 'Linh Tran' }).getByRole('button', { name: 'Send link' }).click();
    await expect(page.getByText('Link sent to Linh Tran')).toBeVisible();
    await expect(list.locator('.request-row .row-title')).toHaveText(['Nam Le']);
    await expect(toggle).toContainText('1 waiting');
    await expect(page.locator('.dev-stat')).toHaveText(['0Sent automatically', '100Left of 100', '1Sent by hand', '1Waiting']);

    // Tapping the row again closes the list.
    await toggle.click();
    await expect(list.locator('.request-row')).toHaveCount(0);
  } finally {
    server.stop();
  }
});

test('invite requests — only the owner has a Developer row, and Family no longer holds requests or new-family links', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('button', { name: /^Developer\b/ })).toContainText('No invite requests waiting');
  await page.getByRole('button', { name: /^Family\b/ }).click();
  await expect(page.getByRole('heading', { name: 'Family' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Make link' })).toHaveCount(0);
  await expect(page.getByLabel('Asked for an invite')).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /^Developer\b/ }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

  // A second member has no Developer row.
  const context = await browser.newContext();
  const other = await context.newPage();
  await joinAsNewMember(other, url, familyKey, uniqueName('Mai'));
  await dismissInstallGuideIfShown(other);
  await other.getByRole('button', { name: 'Settings' }).click();
  await expect(other.getByRole('button', { name: /Chores/ })).toBeVisible();
  await expect(other.getByRole('button', { name: /^Developer\b/ })).toHaveCount(0);
  await context.close();
});
