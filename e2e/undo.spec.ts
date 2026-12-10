import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, DOG, slotSwitch, slotRow, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';
import { registerPushSubscription, stubPushManagerSubscribe } from './helpers/push-inbox';
import { familyMs } from './helpers/family-time';

// User story: "As a family member, I can undo my own tap, so that a wrong
// mark gets fixed."

test('undo — given I marked a feed hours ago, undoing it shows not done', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  await setNow(familyMs('2026-04-01', 7, 0));
  const name = uniqueName('Undoer');
  await joinAsNewMember(page, url, familyKey, name);
  await page.reload();
  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Done by you')).toBeVisible();

  await setNow(familyMs('2026-04-01', 14, 0));
  await page.reload();
  await slotSwitch(page, DOG, '7:00').click(); // flip back = undo

  await expect(slotRow(page, DOG, '7:00').getByText('Not done yet')).toBeVisible();
});

test('undo — given I undid a feed, when it saves, other members with alerts on get the undo alert', async ({
  isolatedServer,
  browser,
  pushInbox,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);

  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  const listenerName = uniqueName('UndoListener');
  await stubPushManagerSubscribe(pageA, pushInbox, listenerName);
  await joinAsNewMember(pageA, url, familyKey, listenerName);
  await registerPushSubscription(pageA, pushInbox, listenerName);

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  const undoerName = uniqueName('Undoer');
  await joinAsNewMember(pageB, url, familyKey, undoerName);
  await dismissInstallGuideIfShown(pageB);
  await slotSwitch(pageB, DOG, '7:00').click();
  await expect(pageB.getByText('Done by you')).toBeVisible();
  await pushInbox.waitForMessage((m) => m.payload.body.includes(undoerName)); // the done alert first

  await slotSwitch(pageB, DOG, '7:00').click(); // undo
  await expect(slotRow(pageB, DOG, '7:00').getByText('Not done yet')).toBeVisible();

  const undone = await pushInbox.waitForMessage((m) => m.payload.body.startsWith('↩️'));
  expect(undone.payload.body).toBe(`↩️ ${undoerName} undid ${DOG} (7:00)`);

  await contextA.close();
  await contextB.close();
});

test('undo — given another member marked a feed, when I look at it, I have no undo option', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);

  const contextMarker = await browser.newContext();
  const markerPage = await contextMarker.newPage();
  const markerName = uniqueName('OtherMarker');
  await joinAsNewMember(markerPage, url, familyKey, markerName);
  await dismissInstallGuideIfShown(markerPage);
  await slotSwitch(markerPage, DOG, '19:00').click();
  await expect(markerPage.getByText('Done by you')).toBeVisible();
  await contextMarker.close();

  const viewerName = uniqueName('Onlooker');
  await joinAsNewMember(page, url, familyKey, viewerName);
  await dismissInstallGuideIfShown(page);
  await expect(page.getByText(`Done by ${markerName}`)).toBeVisible();

  // Tapping someone else's mark shakes the switch and changes nothing (BR-32).
  await slotSwitch(page, DOG, '19:00').click();
  await expect(page.getByText(`Done by ${markerName}`)).toBeVisible();
  await expect(page.getByText('Done by you')).toHaveCount(0);
});
