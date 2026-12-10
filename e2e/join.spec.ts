import { test, expect } from './fixtures';
import { SHARED_BASE_URL } from './helpers/shared-server';
import { sharedFamilyKey, uniqueName, joinAsNewMember, pickMember, dismissInstallGuideIfShown } from './helpers/family';
import { registerPushSubscription } from './helpers/push-inbox';

// User story: "As a family member, I can join from the family link, so that
// I can see and share the dog's feeds."

test('join — given I open the family link, picking my name from the list shows Today as that member', async ({
  page,
  browser,
}) => {
  const key = sharedFamilyKey();
  const name = uniqueName('Pick');
  // One device creates the member first, so their name is on the list.
  await joinAsNewMember(page, '', key, name);

  const context2 = await browser.newContext({ baseURL: SHARED_BASE_URL });
  const page2 = await context2.newPage();
  await pickMember(page2, '', key, name);
  await expect(page2.getByRole('heading', { name: 'Today' })).toBeVisible();
  await context2.close();
});

test('join — given my name is not listed, adding a name and choosing a color and emoji joins me as a new member', async ({
  page,
}) => {
  const key = sharedFamilyKey();
  const name = uniqueName('AddName');
  await page.goto(`/join/${key}`);

  const addMyName = page.getByRole('button', { name: 'Add my name' });
  if (!(await addMyName.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: "I'm not on the list" }).click();
  }
  await page.getByLabel('Your name').fill(name);
  // Design: one color and one emoji start pre-picked; choosing a different
  // one is what "choose a color or emoji" asks for.
  await page.getByRole('radiogroup', { name: 'Color' }).getByRole('radio').nth(1).click();
  await page.getByRole('radiogroup', { name: 'Emoji' }).getByRole('radio').nth(1).click();
  await page.getByRole('button', { name: /^(Join the family|Add my name)$/ }).click();

  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await dismissInstallGuideIfShown(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText(name)).toBeVisible();
});

test('join — given someone joins, when they finish, no member gets an alert', async ({
  page,
  browser,
  pushInbox,
}) => {
  const key = sharedFamilyKey();
  const listenerName = uniqueName('Listener');
  await joinAsNewMember(page, '', key, listenerName);
  await registerPushSubscription(page, pushInbox, listenerName);

  const context2 = await browser.newContext({ baseURL: SHARED_BASE_URL });
  const page2 = await context2.newPage();
  const joinerName = uniqueName('Joiner');
  await joinAsNewMember(page2, '', key, joinerName);
  await context2.close();

  await pushInbox.assertNoMessage(() => true, 3000);
});

// User story: "As a stranger without the family link, I can see no family
// data, so that the family's record stays private."

test('stranger — given I open DoneYet without the family link or a joined device, the page shows no names or feeds', async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: SHARED_BASE_URL });
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Never forget a chore. Never feed the dog twice.' })).toBeVisible();
  await page.getByRole('link', { name: 'Open DoneYet' }).last().click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByText('DoneYet is for family only')).toBeVisible();
  await expect(page.getByText('Cho chó ăn')).toHaveCount(0);
  await context.close();
});
