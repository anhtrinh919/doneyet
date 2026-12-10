import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { familyMs } from '../helpers/family-time';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { addDays, familyToday } from './helpers';

test('a non-daily chore sends no hour-late alert, then one days-late alert the next day', async ({ isolatedServer, page, pushInbox }) => {
  const { url, familyKey, setNow } = isolatedServer;
  const dueDate = addDays(familyToday(), 1);
  await setNow(familyMs(dueDate, 6, 0));
  const listener = uniqueName('Listener');
  await stubPushManagerSubscribe(page, pushInbox, listener);
  await joinAsNewMember(page, url, familyKey, listener);
  await registerPushSubscription(page, pushInbox, listener);
  const choreName = uniqueName('Sheets');
  expect((await createChore(page, url, dailyChoreFields({ name: choreName, emoji: '🛏️', schedule: { kind: 'everyN', n: 2, unit: 'day' }, slots: [{ time: '07:00' }] }))).status).toBe(201);
  await setNow(familyMs(dueDate, 7, 0));
  await pushInbox.waitForMessage((message) => message.payload.body === `⏰ Time for 🛏️ ${choreName} (7:00)`);
  await setNow(familyMs(dueDate, 8, 0));
  await pushInbox.assertNoMessage((message) => message.payload.body.includes(choreName) && message.payload.body.startsWith('⚠️'), 1000);
  await setNow(familyMs(addDays(dueDate, 1), 7, 0));
  const overdue = await pushInbox.waitForMessage((message) => message.payload.body === `⚠️ 🛏️ ${choreName} (7:00) is 1 day late`);
  await setNow(familyMs(addDays(dueDate, 1), 7, 5));
  await pushInbox.assertNoMessage((message) => message.payload.body.includes(choreName) && message.receivedAt > overdue.receivedAt, 1000);
});
