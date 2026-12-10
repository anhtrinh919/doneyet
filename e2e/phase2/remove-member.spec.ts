import { test, expect } from '../fixtures';
import {
  uniqueName,
  joinAsNewMember,
  pickMember,
  dismissInstallGuideIfShown,
  DOG,
  slotSwitch,
} from '../helpers/family';
import { seedDogChore } from '../helpers/server';
import { getToday, removeMember } from './helpers';

// User story: "As a manager, I can remove a member, so that someone who
// left the family leaves the list."

test('manager — given I remove a member, their phone next talking to DoneYet shows no family data', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const name = uniqueName('Leaver');
  await joinAsNewMember(page2, url, familyKey, name);
  await dismissInstallGuideIfShown(page2);

  const memberToday = await getToday(page2, url);
  const memberId = memberToday.json.me?.memberId;
  expect(typeof memberId).toBe('number');

  const removed = await removeMember(page, url, memberId);
  expect(removed.status).toBe(204); // GIVEN: really removed

  await page2.reload();
  await expect(page2.getByRole('heading', { name: 'DoneYet is for family only' })).toBeVisible({
    timeout: 5000,
  });

  await context2.close();
});

test('manager — given a removed member\'s marks exist, anyone looking at those days still sees that member on the mark', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const memberName = uniqueName('ToBeRemoved');
  await joinAsNewMember(page2, url, familyKey, memberName);
  await dismissInstallGuideIfShown(page2);
  await slotSwitch(page2, DOG, '7:00').click();
  await expect(page2.getByText('Done by you')).toBeVisible();

  const memberToday = await getToday(page2, url);
  const memberId = memberToday.json.me?.memberId;

  const removed = await removeMember(page, url, memberId);
  expect(removed.status).toBe(204); // GIVEN: really removed

  const afterToday = await getToday(page, url);
  const entry = afterToday.json.members?.find((m: { id: number }) => m.id === memberId);
  expect(entry?.removed).toBe(true); // GIVEN: shows as removed, not gone from the list

  await page.reload();
  await expect(page.getByText(`Done by ${memberName}`)).toBeVisible({ timeout: 5000 });

  await context2.close();
});

test('manager — given a removed member opens the family link and picks their old name, they return as the same person', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const context2 = await browser.newContext();
  const page2 = await context2.newPage();
  const memberName = uniqueName('Returner');
  await joinAsNewMember(page2, url, familyKey, memberName);
  await dismissInstallGuideIfShown(page2);
  await slotSwitch(page2, DOG, '19:00').click();
  await expect(page2.getByText('Done by you')).toBeVisible();

  const memberToday = await getToday(page2, url);
  const memberId = memberToday.json.me?.memberId;

  const removed = await removeMember(page, url, memberId);
  expect(removed.status).toBe(204); // GIVEN: really removed

  await context2.clearCookies();
  await pickMember(page2, url, familyKey, memberName);

  // Returning as the same person: their old evening mark now shows as theirs
  // again, not as "Done by <name>" from a stranger.
  await expect(page2.getByText('Done by you')).toBeVisible({ timeout: 5000 });

  await context2.close();
});
