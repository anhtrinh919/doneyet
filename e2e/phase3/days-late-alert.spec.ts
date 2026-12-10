import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { vnMs } from '../helpers/vietnam-time';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { addDays, vnToday } from './helpers';

test('a non-daily chore sends no hour-late alert, then one days-late alert the next day', async ({ isolatedServer, page, pushInbox }) => {
  const { url, familyKey, setNow } = isolatedServer;
  const dueDate = addDays(vnToday(), 1);
  await setNow(vnMs(dueDate, 6, 0));
  const listener = uniqueName('Listener');
  await stubPushManagerSubscribe(page, pushInbox, listener);
  await joinAsNewMember(page, url, familyKey, listener);
  await registerPushSubscription(page, pushInbox, listener);
  const choreName = uniqueName('Sheets');
  expect((await createChore(page, url, dailyChoreFields({ name: choreName, emoji: '🛏️', schedule: { kind: 'everyN', n: 2, unit: 'day' }, slots: [{ time: '07:00' }] }))).status).toBe(201);
  await setNow(vnMs(dueDate, 7, 0));
  await pushInbox.waitForMessage((message) => message.payload.body === `⏰ Time for 🛏️ ${choreName} (7:00)`);
  await setNow(vnMs(dueDate, 8, 0));
  await pushInbox.assertNoMessage((message) => message.payload.body.includes(choreName) && message.payload.body.startsWith('⚠️'), 1000);
  await setNow(vnMs(addDays(dueDate, 1), 7, 0));
  const overdue = await pushInbox.waitForMessage((message) => message.payload.body === `⚠️ 🛏️ ${choreName} (7:00) is 1 day late`);
  await setNow(vnMs(addDays(dueDate, 1), 7, 5));
  await pushInbox.assertNoMessage((message) => message.payload.body.includes(choreName) && message.receivedAt > overdue.receivedAt, 1000);
});
