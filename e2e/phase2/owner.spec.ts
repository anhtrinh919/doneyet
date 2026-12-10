import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { getToday, setMemberRole } from './helpers';

// User story: "As the owner, Papa, I stay a manager for good, so that the
// family always has me to run it."
// spec/phase-2-family-and-chores/user-stories.md, "### Owner"

test('owner — given phase 2 starts, when Papa opens Settings, then Papa has the manager tools', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;
  // Contract, data model "family": the first member to join a fresh family
  // becomes its owner, and the owner is always a manager.
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByText('Manage', { exact: true })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('button', { name: /^Family\b/ })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('button', { name: 'Chores' })).toBeVisible({ timeout: 5000 });
});

test('owner — given another manager tries to remove Papa or take Papa\'s manager role, DoneYet does not offer that action', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  const papaName = uniqueName('Papa');
  await joinAsNewMember(page, url, familyKey, papaName);
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const managerName = uniqueName('SecondManager');
  await joinAsNewMember(page2, url, familyKey, managerName);
  await dismissInstallGuideIfShown(page2);

  const member2Today = await getToday(page2, url);
  const member2Id = member2Today.json.me?.memberId;
  expect(typeof member2Id).toBe('number');

  // Make member 2 a real second manager first — this is itself the subject
  // of roles.spec.ts's own test; here it is only a precondition, asserted
  // explicitly so this test fails at the right place if promotion isn't
  // wired up yet, rather than passing by accident because Papa's row simply
  // has no actions for anyone yet.
  const promoted = await setMemberRole(page, url, member2Id, 'manager');
  expect(promoted.status).toBe(200);

  await page2.reload();
  await page2.getByRole('button', { name: 'Settings' }).click();
  await page2.getByRole('button', { name: /^Family\b/ }).click({ timeout: 5000 });
  await expect(page2.getByRole('button', { name: `Options for ${papaName}` })).toHaveCount(0);

  await context2.close();
});
