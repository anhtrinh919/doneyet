import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, DOG, slotSwitch, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';
import { registerPushSubscription, stubPushManagerSubscribe } from './helpers/push-inbox';
import { familyMs } from './helpers/family-time';

// User story: "As a family member, I can get an alert when someone else
// feeds the dog, so that I know without asking."

test('alerts — given my alerts are on, another member marking the morning feed at 7:12 gets me the fed alert', async ({
  isolatedServer,
  browser,
  pushInbox,
}) => {
  const { url, familyKey, setNow, dataDir } = isolatedServer;
  const { morningSlotId } = seedDogChore(dataDir);

  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageA, pushInbox, listenerName);
  await joinAsNewMember(pageA, url, familyKey, listenerName);
  await registerPushSubscription(pageA, pushInbox, listenerName);

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  const markerName = uniqueName('Marker');
  await joinAsNewMember(pageB, url, familyKey, markerName);

  await setNow(familyMs('2026-03-04', 7, 12));
  await pageB.reload();
  await slotSwitch(pageB, DOG, '7:00').click();
  await expect(pageB.getByText('Done by you')).toBeVisible();

  const received = await pushInbox.waitForMessage((m) => m.payload.body.includes(markerName));
  expect(received.payload.title).toBe('DoneYet');
  expect(received.payload.body).toBe(`🐕 ${markerName} did ${DOG} (7:00) at 7:12`);
  expect(received.payload.tag).toBe(`2026-03-04-${morningSlotId}`);

  await contextA.close();
  await contextB.close();
});

test('alerts — given I marked a feed, when it saves, none of my devices gets an alert for it', async ({
  isolatedServer,
  browser,
  pushInbox,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const context = await browser.newContext();
  const page = await context.newPage();
  const name = uniqueName('SelfMarker');
  await stubPushManagerSubscribe(page, pushInbox, name);
  await joinAsNewMember(page, url, familyKey, name);
  await registerPushSubscription(page, pushInbox, name);
  await dismissInstallGuideIfShown(page);

  await slotSwitch(page, DOG, '19:00').click();
  await expect(page.getByText('Done by you')).toBeVisible();

  await pushInbox.assertNoMessage(() => true, 3000);
  await context.close();
});
