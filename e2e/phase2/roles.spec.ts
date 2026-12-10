import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { getToday, setMemberRole } from './helpers';

// User story: "As a manager, I can make a member a manager, or take that
// role away, so that more than one person can run the family."

test('manager — given a member is not a manager, when I make them one, they get the manager tools on their next screen load', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa')); // first joiner = owner/manager
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const name = uniqueName('Promotee');
  await joinAsNewMember(page2, url, familyKey, name);
  await dismissInstallGuideIfShown(page2);

  await page2.getByRole('button', { name: 'Settings' }).click();
  await expect(page2.getByRole('button', { name: /^Family\b/ })).toHaveCount(0); // GIVEN: not a manager yet

  const memberToday = await getToday(page2, url);
  const memberId = memberToday.json.me?.memberId;
  expect(typeof memberId).toBe('number');

  const result = await setMemberRole(page, url, memberId, 'manager');
  expect(result.status).toBe(200);

  await page2.reload();
  await page2.getByRole('button', { name: 'Settings' }).click();
  await expect(page2.getByRole('button', { name: /^Family\b/ })).toBeVisible({ timeout: 5000 });

  await context2.close();
});

test('manager — given another manager is not Papa, when I take their role away, they lose the manager tools', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const name = uniqueName('Demotee');
  await joinAsNewMember(page2, url, familyKey, name);
  await dismissInstallGuideIfShown(page2);

  const memberToday = await getToday(page2, url);
  const memberId = memberToday.json.me?.memberId;
  expect(typeof memberId).toBe('number');

  const promoted = await setMemberRole(page, url, memberId, 'manager');
  expect(promoted.status).toBe(200);
  await page2.reload();
  await page2.getByRole('button', { name: 'Settings' }).click();
  await expect(page2.getByRole('button', { name: /^Family\b/ })).toBeVisible({ timeout: 5000 }); // GIVEN: really a manager

  const demoted = await setMemberRole(page, url, memberId, 'member');
  expect(demoted.status).toBe(200);
  await page2.reload();
  await page2.getByRole('button', { name: 'Settings' }).click();
  await expect(page2.getByRole('button', { name: /^Family\b/ })).toHaveCount(0);

  await context2.close();
});
