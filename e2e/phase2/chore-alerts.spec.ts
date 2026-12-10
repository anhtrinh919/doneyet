import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { apiCall, createChore, dailyChoreFields, getToday } from './helpers';

// User stories: "As a family member, I get an alert when someone else marks
// or undoes any chore, so that I know without asking." and "As a family
// member, I can undo my own tap on any chore, so that the record stays
// true."

test('family member — given my alerts are on, another member marking a slot shows my phone an alert naming them and the chore', async ({
  isolatedServer,
  browser,
  pushInbox,
}) => {
  const { url, familyKey } = isolatedServer;

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('AlertChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const slotId = created.json.chore?.slots?.[0]?.id;
  const date = (await getToday(setupPage, url)).json.date;
  await contextSetup.close();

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

  const marked = await apiCall(pageB, 'PUT', `${url}/api/marks/${date}/${slotId}`);
  expect(marked.status).toBe(201); // WHEN: another member marks the slot

  const received = await pushInbox.waitForMessage((m) => m.payload.body.includes(markerName));
  expect(received.payload.body).toContain(choreName);

  await contextA.close();
  await contextB.close();
});

test('family member — given I marked a slot, undoing it shows not done and the others get an "undone" alert', async ({
  isolatedServer,
  browser,
  pushInbox,
}) => {
  const { url, familyKey } = isolatedServer;

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('UndoAlertChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const slotId = created.json.chore?.slots?.[0]?.id;
  const date = (await getToday(setupPage, url)).json.date;
  await contextSetup.close();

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

  const marked = await apiCall(pageB, 'PUT', `${url}/api/marks/${date}/${slotId}`);
  expect(marked.status).toBe(201); // GIVEN: I marked the slot
  await pushInbox.waitForMessage((m) => m.payload.body.includes(undoerName)); // the "done" alert first

  const undone = await apiCall(pageB, 'DELETE', `${url}/api/marks/${date}/${slotId}`);
  expect(undone.status).toBe(204); // WHEN: I undo it

  const today = await getToday(pageB, url);
  const chore = today.json.chores?.find((c: { id: number }) => c.id === created.json.chore?.id);
  const slot = chore?.slots?.find((s: { id: number }) => s.id === slotId);
  expect(slot?.mark).toBeNull();

  const undoAlert = await pushInbox.waitForMessage((m) => m.payload.body.startsWith('↩️'));
  expect(undoAlert.payload.body).toContain(undoerName);
  expect(undoAlert.payload.body).toContain(choreName);

  await contextA.close();
  await contextB.close();
});
