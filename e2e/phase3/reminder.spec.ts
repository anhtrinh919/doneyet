import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, patchChore } from '../phase2/helpers';
import { addDays, reminderText, familyToday } from './helpers';

// User story: "As a family member, I get a reminder at a chore's time, so
// that nobody forgets it."

test('family member — given the 7:00 slot of a chore is not done, when it turns 7:00, every member who has not muted it gets the reminder, in their own language', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 6, 55));

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('ReminderChore');
  const emoji = '🧹';
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, emoji, slots: [{ time: '07:00' }] }));
  expect(created.status).toBe(201); // GIVEN: the 7:00 slot exists and is not done
  await contextSetup.close();

  const contextEn = await browser.newContext();
  const pageEn = await contextEn.newPage();
  const enName = uniqueName('EnListener');
  await stubPushManagerSubscribe(pageEn, pushInbox, enName);
  await joinAsNewMember(pageEn, url, familyKey, enName, 'en');
  await registerPushSubscription(pageEn, pushInbox, enName);

  const contextVi = await browser.newContext({ locale: 'vi-VN' });
  const pageVi = await contextVi.newPage();
  const viName = uniqueName('ViListener');
  await stubPushManagerSubscribe(pageVi, pushInbox, viName);
  await joinAsNewMember(pageVi, url, familyKey, viName, 'vi');
  await registerPushSubscription(pageVi, pushInbox, viName);

  await setNow(familyMs(day, 7, 0)); // WHEN: it turns 7:00 — one reminder tick

  const enPush = await pushInbox.waitForMessage((m) => m.payload.body.startsWith('⏰') && m.payload.body.includes(choreName));
  expect(enPush.payload.title).toBe('DoneYet');
  expect(enPush.payload.body).toBe(reminderText('en', emoji, choreName, '7:00'));

  const viPush = await pushInbox.waitForMessage((m) => m.payload.body.startsWith('⏰') && m.payload.body !== enPush.payload.body);
  expect(viPush.payload.body).toBe(reminderText('vi', emoji, choreName, '7:00'));

  await contextEn.close();
  await contextVi.close();
});

test('family member — given the slot was marked before 7:00, when it turns 7:00, then no reminder goes out', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 6, 30));

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const markedName = uniqueName('MarkedBeforeChore');
  const controlName = uniqueName('UnmarkedControlChore');
  const markedCreated = await createChore(setupPage, url, dailyChoreFields({ name: markedName, slots: [{ time: '07:00' }] }));
  const controlCreated = await createChore(setupPage, url, dailyChoreFields({ name: controlName, slots: [{ time: '07:00' }] }));
  expect(markedCreated.status).toBe(201);
  expect(controlCreated.status).toBe(201);
  const markedSlotId = markedCreated.json.chore.slots[0].id;
  const marked = await apiCall(setupPage, 'PUT', `${url}/api/marks/${day}/${markedSlotId}`);
  expect(marked.status).toBe(201); // GIVEN: the slot was marked before 7:00
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  await setNow(familyMs(day, 7, 0)); // WHEN: it turns 7:00

  await pushInbox.waitForMessage((m) => m.payload.body.includes(controlName)); // positive control: the unmarked slot DOES get a reminder
  await pushInbox.assertNoMessage((m) => m.payload.body.includes(markedName), 1500); // THEN: no reminder for the already-marked slot

  await contextListener.close();
});

test('family member — given the chore is paused that day, when its time comes, then no reminder goes out', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 6, 30));

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const pausedName = uniqueName('PausedTodayChore');
  const controlName = uniqueName('UnpausedControlChore');
  const pausedCreated = await createChore(setupPage, url, dailyChoreFields({ name: pausedName, slots: [{ time: '07:00' }] }));
  const controlCreated = await createChore(setupPage, url, dailyChoreFields({ name: controlName, slots: [{ time: '07:00' }] }));
  expect(pausedCreated.status).toBe(201);
  expect(controlCreated.status).toBe(201);
  const paused = await patchChore(setupPage, url, pausedCreated.json.chore.id, { paused: true, pausedUntil: null });
  expect(paused.status).toBe(200); // GIVEN: the chore is paused that day
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  await setNow(familyMs(day, 7, 0)); // WHEN: its time comes

  await pushInbox.waitForMessage((m) => m.payload.body.includes(controlName)); // positive control: the unpaused chore DOES get a reminder
  await pushInbox.assertNoMessage((m) => m.payload.body.includes(pausedName), 1500); // THEN: no reminder for the paused chore

  await contextListener.close();
});
