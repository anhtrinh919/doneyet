import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { apiCall, resetFamilyLink } from './helpers';

// User story: "As a manager, I can reset the family link, so that the old
// link stops working."

test('manager — given I reset the link, when anyone opens the old link, they cannot join', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const reset = await resetFamilyLink(page, url);
  expect(reset.status).toBe(201); // GIVEN: the link was really reset
  const newKey = reset.json.familyKey;
  expect(typeof newKey).toBe('string');
  expect(newKey).not.toBe(familyKey);

  // A stranger trying to join with the OLD link's key.
  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const joinAttempt = await apiCall(page2, 'POST', `${url}/api/families/${familyKey}/members`, {
    name: uniqueName('TooLate'),
    color: '#F4C6D3',
    emoji: '🌸',
    language: 'en',
  });
  expect(joinAttempt.status).toBe(404);
  expect(joinAttempt.json?.error?.code).toBe('LINK_INVALID');

  await context2.close();
});

test('manager — given I reset the link, when a joined member opens DoneYet, they stay in', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const name = uniqueName('AlreadyIn');
  await joinAsNewMember(page2, url, familyKey, name);
  await dismissInstallGuideIfShown(page2);

  const reset = await resetFamilyLink(page, url);
  expect(reset.status).toBe(201); // GIVEN: the link was really reset

  await page2.reload();
  await expect(page2.getByRole('heading', { name: 'Today' })).toBeVisible({ timeout: 5000 });
  await expect(page2.getByRole('heading', { name: 'DoneYet is for family only' })).toHaveCount(0);

  await context2.close();
});
