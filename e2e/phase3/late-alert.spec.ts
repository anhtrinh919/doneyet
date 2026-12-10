import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields } from '../phase2/helpers';
import { addDays, lateText, familyToday } from './helpers';

// User story: "As a family member, I get one late alert when a chore is
// still not done an hour after its time, so that it still gets done."

test('family member — given the 7:00 slot is still not done, when it turns 8:00, every member who has not muted it gets the late alert once, and never again that day', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  const emoji = '🧺';
  await setNow(familyMs(day, 6, 30));

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('LateChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, emoji, slots: [{ time: '07:00' }] }));
  expect(created.status).toBe(201); // GIVEN: the 7:00 slot is still not done
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  await setNow(familyMs(day, 8, 0)); // WHEN: it turns 8:00

  const late = await pushInbox.waitForMessage((m) => m.payload.body.includes(choreName));
  expect(late.payload.body).toBe(lateText('en', emoji, choreName, '7:00')); // THEN: the late alert

  await setNow(familyMs(day, 8, 5)); // a second tick, same day
  await setNow(familyMs(day, 9, 0)); // a third tick, same day
  await pushInbox.assertNoMessage(
    (m) => m.payload.body.includes(choreName) && m.receivedAt > late.receivedAt,
    1000,
  ); // THEN: never again that day
});

test('family member — given the slot was marked and then undone before 8:00, when it turns 8:00, then the late alert still goes out', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 7, 10));

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('UndoneLateChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, slots: [{ time: '07:00' }] }));
  expect(created.status).toBe(201);
  const slotId = created.json.chore.slots[0].id;
  const marked = await apiCall(setupPage, 'PUT', `${url}/api/marks/${day}/${slotId}`);
  expect(marked.status).toBe(201); // GIVEN: marked at 7:10
  const undone = await apiCall(setupPage, 'DELETE', `${url}/api/marks/${day}/${slotId}`);
  expect(undone.status).toBe(204); // GIVEN: then undone, before 8:00
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  await setNow(familyMs(day, 8, 0)); // WHEN: it turns 8:00

  const late = await pushInbox.waitForMessage((m) => m.payload.body.includes(choreName));
  expect(late.payload.body.startsWith('⚠️')).toBe(true); // THEN: the late alert still goes out

  await contextListener.close();
});
