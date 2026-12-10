import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { familyMs } from '../helpers/family-time';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { addDays, familyToday } from './helpers';

// User story: "As a family member, I still get a missed reminder after the
// home PC was off, so that downtime does not hide a chore."

test('family member — given the PC was off at 7:00 and comes back at 7:20, when it starts, then it sends the 7:00 reminder if the slot is not done', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 6, 55)); // GIVEN: the PC was on just before 7:00

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('DowntimeChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, slots: [{ time: '07:00' }] }));
  expect(created.status).toBe(201);
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  // GIVEN: the PC was off through 7:00 (no tick ran at 7:00) — WHEN: it
  // starts back up at 7:20, having skipped straight from 6:55 to 7:20.
  await setNow(familyMs(day, 7, 20));

  const reminder = await pushInbox.waitForMessage((m) => m.payload.body.includes(choreName));
  expect(reminder.payload.body.startsWith('⏰')).toBe(true); // THEN: it sends the 7:00 reminder

  await contextListener.close();
});

test('family member — given the PC comes back at 8:30, when it starts, then it sends only the late alert, never both, and nothing from an earlier day', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day1 = addDays(familyToday(), 1);
  const day2 = addDays(day1, 1);
  await setNow(familyMs(day1, 6, 50)); // GIVEN: day1's 7:00 slot exists, not done

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('OvernightChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, slots: [{ time: '07:00' }] }));
  expect(created.status).toBe(201);
  const slotId = created.json.chore.slots[0].id;
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  // WHEN: the PC comes back at 8:30 the NEXT day — it skipped all of day1's
  // remaining hours and day2's morning in one jump.
  await setNow(familyMs(day2, 8, 30));

  const late = await pushInbox.waitForMessage((m) => m.payload.tag === `${day2}-${slotId}`);
  expect(late.payload.body.startsWith('⚠️')).toBe(true); // THEN: only the late alert

  await pushInbox.assertNoMessage(
    (m) => m.payload.tag === `${day2}-${slotId}` && m.payload.body.startsWith('⏰'),
    500,
  ); // never both (no day2 reminder)
  await pushInbox.assertNoMessage((m) => m.payload.tag.startsWith(day1), 500); // and nothing from day1, an earlier day

  await contextListener.close();
});
