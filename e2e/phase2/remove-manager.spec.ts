import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { getToday, setMemberRole, removeMember } from './helpers';

// User story: "As a manager, I can remove another manager, except Papa, so
// that the manager list stays right."
// Given another manager is not Papa, when I remove them, then they leave
// the family like any member.

test('manager — given another manager is not Papa, when I remove them, they leave the family like any member', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const name = uniqueName('OtherManager');
  await joinAsNewMember(page2, url, familyKey, name);
  await dismissInstallGuideIfShown(page2);

  const memberToday = await getToday(page2, url);
  const memberId = memberToday.json.me?.memberId;
  expect(typeof memberId).toBe('number');

  const promoted = await setMemberRole(page, url, memberId, 'manager');
  expect(promoted.status).toBe(200);
  await page2.reload();
  await page2.getByRole('button', { name: 'Settings' }).click();
  await expect(page2.getByText('Manage', { exact: true })).toBeVisible({ timeout: 5000 }); // GIVEN: a real second manager

  const removed = await removeMember(page, url, memberId);
  expect(removed.status).toBe(204);

  await page2.reload();
  await expect(page2.getByRole('heading', { name: 'DoneYet is for family only' })).toBeVisible({
    timeout: 5000,
  });

  await context2.close();
});
