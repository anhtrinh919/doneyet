import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, getToday } from '../phase2/helpers';
import { addDays, alertsSwitch, openChoreAlerts, bellButton, familyToday } from './helpers';

// User story: "As a family member, I can mute a chore for myself, so that I
// only hear about chores I care about."

test('family member — given I turn a chore off in Settings → Alerts, when anyone marks, undoes, or misses it, none of my phones gets an alert for it', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 6, 30));

  const contextMuter = await browser.newContext();
  const pageMuter = await contextMuter.newPage();
  const muterName = uniqueName('Papa');
  await stubPushManagerSubscribe(pageMuter, pushInbox, muterName);
  await joinAsNewMember(pageMuter, url, familyKey, muterName); // first joiner = owner/manager
  await registerPushSubscription(pageMuter, pushInbox, muterName);
  await dismissInstallGuideIfShown(pageMuter);

  const mutedName = uniqueName('MutedChore');
  const controlName = uniqueName('StillOnChore');
  const mutedCreated = await createChore(pageMuter, url, dailyChoreFields({ name: mutedName, slots: [{ time: '08:00' }] }));
  const controlCreated = await createChore(pageMuter, url, dailyChoreFields({ name: controlName, slots: [{ time: '09:00' }] }));
  expect(mutedCreated.status).toBe(201);
  expect(controlCreated.status).toBe(201);
  const mutedSlotId = mutedCreated.json.chore.slots[0].id;
  const controlSlotId = controlCreated.json.chore.slots[0].id;

  await pageMuter.reload();
  await pageMuter.getByRole('button', { name: 'Settings' }).click();
  await openChoreAlerts(pageMuter);
  await alertsSwitch(pageMuter, mutedName).click(); // GIVEN: I turn the chore off in Settings → Alerts
  await expect(alertsSwitch(pageMuter, mutedName)).not.toBeChecked({ timeout: 5000 });

  const contextMarker = await browser.newContext();
  const pageMarker = await contextMarker.newPage();
  const markerName = uniqueName('Marker');
  await joinAsNewMember(pageMarker, url, familyKey, markerName);
  await dismissInstallGuideIfShown(pageMarker);

  // WHEN: another member marks the muted chore — THEN: no alert for me. The
  // control chore's mark is the positive control (proves the alert pipeline
  // is actually live, not just quiet by accident) — then undone so its own
  // 09:00 reminder can still fire later, for a second positive control.
  const marked = await apiCall(pageMarker, 'PUT', `${url}/api/marks/${day}/${mutedSlotId}`);
  expect(marked.status).toBe(201);
  const controlMarked = await apiCall(pageMarker, 'PUT', `${url}/api/marks/${day}/${controlSlotId}`);
  expect(controlMarked.status).toBe(201);
  await pushInbox.waitForMessage((m) => m.payload.body.includes(controlName));
  await pushInbox.assertNoMessage((m) => m.payload.body.includes(mutedName), 1500);
  const controlUndone = await apiCall(pageMarker, 'DELETE', `${url}/api/marks/${day}/${controlSlotId}`);
  expect(controlUndone.status).toBe(204);

  // WHEN: it is undone — THEN: still no alert for me.
  const undone = await apiCall(pageMarker, 'DELETE', `${url}/api/marks/${day}/${mutedSlotId}`);
  expect(undone.status).toBe(204);
  await pushInbox.assertNoMessage((m) => m.payload.body.includes(mutedName), 1500);

  // WHEN: its time comes and it is missed — THEN: no reminder for me either.
  await setNow(familyMs(day, 8, 0));
  await pushInbox.assertNoMessage((m) => m.payload.body.includes(mutedName), 1500);

  // Positive control: the control chore's own reminder does arrive at 09:00,
  // proving reminders themselves are still flowing.
  await setNow(familyMs(day, 9, 0));
  await pushInbox.waitForMessage((m) => m.payload.body.includes(controlName) && m.payload.body.startsWith('⏰'));

  await contextMarker.close();
  await contextMuter.close();
});

test('family member — given I tap the bell on a chore\'s card on Today, when I look again, then the bell shows muted, and no slot was flipped', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const choreName = uniqueName('BellChore');
  const created = await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '10:00' }] }));
  expect(created.status).toBe(201);
  await page.reload();

  await bellButton(page, choreName, false).click(); // WHEN: I tap the bell

  await page.reload(); // "when I look again"
  await expect(bellButton(page, choreName, true)).toBeVisible({ timeout: 5000 }); // THEN: the bell shows muted

  const today = await getToday(page, url);
  const chore = today.json.chores.find((c: { name: string }) => c.name === choreName);
  const slot = chore?.slots?.find((s: { time: string }) => s.time === '10:00');
  expect(slot?.mark).toBeNull(); // THEN: no slot was flipped
});

test('family member — given a manager adds a new chore, when I open Settings → Alerts, then it is on for me', async ({
  isolatedServer, browser,
}) => {
  const { url, familyKey } = isolatedServer;

  const contextManager = await browser.newContext();
  const pageManager = await contextManager.newPage();
  await joinAsNewMember(pageManager, url, familyKey, uniqueName('Papa'));

  const contextMember = await browser.newContext();
  const pageMember = await contextMember.newPage();
  const memberName = uniqueName('Member');
  await joinAsNewMember(pageMember, url, familyKey, memberName);
  await dismissInstallGuideIfShown(pageMember);

  const choreName = uniqueName('NewChoreForMember');
  const created = await createChore(pageManager, url, dailyChoreFields({ name: choreName })); // WHEN: a manager adds a new chore
  expect(created.status).toBe(201);

  const today = await getToday(pageMember, url);
  const chore = today.json.chores.find((c: { name: string }) => c.name === choreName);
  expect(chore?.muted).toBe(false); // THEN: it is on for me

  await pageMember.reload();
  await pageMember.getByRole('button', { name: 'Settings' }).click();
  await openChoreAlerts(pageMember);
  await expect(alertsSwitch(pageMember, choreName)).toBeChecked({ timeout: 5000 }); // THEN, on screen: Settings → Alerts shows it on

  await contextManager.close();
  await contextMember.close();
});
