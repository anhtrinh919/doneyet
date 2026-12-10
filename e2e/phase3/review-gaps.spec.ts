import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown, slotSwitch, slotRow } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { familyMs } from '../helpers/family-time';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { addDays, alertsSwitch, openChoreAlerts, bellButton, dateLineEn, historyButton, lateText, reminderText, familyToday } from './helpers';

// Behaviours a code review found with no test yet (contract:
// spec/phase-3-reminders-and-history/contract.md). One test per behaviour.

test('family member — given I tap the bell twice before its mute request replies, only one request is sent, and the bell ends muted', async ({
  isolatedServer, page,
}) => {
  // contract, Repeated actions: "Bell tapped twice fast ... The page ignores
  // taps while one is pending (build choice)."
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const choreName = uniqueName('DebounceBellChore');
  const created = await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201);
  await page.reload();

  let muteRequests = 0;
  let releaseHold: (() => void) | undefined;
  const held = new Promise<void>((resolve) => { releaseHold = resolve; });
  await page.route('**/api/members/current/muted-chores/*', async (route) => {
    if (route.request().method() !== 'PUT') { await route.continue(); return; }
    muteRequests += 1;
    await held; // hold the request in flight until we release it below
    await route.continue();
  });

  const bell = bellButton(page, choreName, false);
  await expect(bell).toBeVisible();
  // Two clicks dispatched in the same page.evaluate call, with no await
  // between them — this is the only way to land the second tap before
  // Preact's own re-render can disable the button, so the assertion below
  // actually exercises the in-JS pending guard (toggleMute's pendingRef),
  // not just the button's `disabled` attribute.
  await bell.evaluate((el) => { (el as HTMLElement).click(); (el as HTMLElement).click(); });

  await page.waitForTimeout(300); // let both synchronous click handlers finish running
  expect(muteRequests).toBe(1); // THEN: exactly one mute request was sent

  releaseHold?.();
  await expect(bellButton(page, choreName, true)).toBeVisible({ timeout: 5000 }); // THEN: the bell ends muted
});

test('family member — given the mute request cannot reach the server, tapping the bell shows the offline toast and the bell stays unmuted', async ({
  isolatedServer, page,
}) => {
  // contract, Mute: "A network failure on the bell or switch shows
  // toast.offlineTitle and leaves the old state (build choice, as marks do)."
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const choreName = uniqueName('OfflineBellChore');
  const created = await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201);
  await page.reload();

  await page.route('**/api/members/current/muted-chores/*', (route) => route.abort());

  await bellButton(page, choreName, false).click();

  // toast.offlineTitle's text ("Not saved — no connection") is not repeated
  // in phase-3's copy.md — it is an existing key, proven by e2e/mark.spec.ts
  // for the same "network failure while marking" path this mute path reuses.
  await expect(page.getByText('Not saved — no connection')).toBeVisible({ timeout: 5000 });
  await expect(bellButton(page, choreName, false)).toBeVisible(); // THEN: still shows unmuted
});

test('family member — given the chore alert switch request cannot reach the server, tapping it shows the offline toast and stays checked', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const choreName = uniqueName('OfflineSwitchChore');
  const created = await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201);
  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  await openChoreAlerts(page);
  await expect(alertsSwitch(page, choreName)).toBeChecked({ timeout: 5000 });

  await page.route('**/api/members/current/muted-chores/*', (route) => route.abort());

  await alertsSwitch(page, choreName).click();

  await expect(page.getByText('Not saved — no connection')).toBeVisible({ timeout: 5000 });
  await expect(alertsSwitch(page, choreName)).toBeChecked(); // THEN: stays checked
});

test('family member — completed daily slots show who and when without a late tag', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = addDays(familyToday(), 1);
  await setNow(familyMs(day, 6, 50));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const lateChoreName = uniqueName('LateRenderChore');
  const onTimeChoreName = uniqueName('OnTimeRenderChore');
  const lateCreated = await createChore(page, url, dailyChoreFields({ name: lateChoreName, slots: [{ time: '07:00' }] }));
  const onTimeCreated = await createChore(page, url, dailyChoreFields({ name: onTimeChoreName, slots: [{ time: '07:00' }] }));
  expect(lateCreated.status).toBe(201);
  expect(onTimeCreated.status).toBe(201);
  await page.reload();

  await setNow(familyMs(day, 7, 30)); // before the late time (8:00)
  await slotSwitch(page, onTimeChoreName, '7:00').click();
  await expect(slotRow(page, onTimeChoreName, '7:00')).toContainText('Done by you', { timeout: 5000 });
  await expect(slotRow(page, onTimeChoreName, '7:00').locator('.late-mark')).toHaveCount(0); // THEN: not late

  await setNow(familyMs(day, 8, 15)); // past the late time
  await slotSwitch(page, lateChoreName, '7:00').click();
  await expect(slotRow(page, lateChoreName, '7:00')).toContainText('Done by you', { timeout: 5000 });
  await expect(slotRow(page, lateChoreName, '7:00').locator('.late-mark')).toHaveCount(0);
});

test('family member — History asks for one before= page at a time even when scrolled fast, and shows "DoneYet started on …" at the end', async ({
  isolatedServer, page,
}) => {
  // contract, Repeated actions: "History scrolled fast to the bottom twice
  // -> the page asks for one nextBefore at a time (build choice)."
  test.setTimeout(60000);
  const { url, familyKey, setNow } = isolatedServer;
  const day0 = familyToday();
  await setNow(familyMs(day0, 6, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  await createChore(page, url, dailyChoreFields({ name: uniqueName('PagingChore'), slots: [{ time: '07:00' }] }));

  const jumpTo = addDays(day0, 20); // 20 past days -> 3 pages of up to 7
  await setNow(familyMs(jumpTo, 7, 0));

  await page.reload();
  await historyButton(page).click();
  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });

  let beforeRequests = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const pendingReleases: Array<() => void> = [];
  await page.route('**/api/history**', async (route) => {
    const reqUrl = route.request().url();
    if (!reqUrl.includes('before=')) { await route.continue(); return; }
    beforeRequests += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise<void>((resolve) => pendingReleases.push(resolve));
    inFlight -= 1;
    await route.continue();
  });

  async function scrollFastRepeatedly(): Promise<void> {
    for (let i = 0; i < 5; i += 1) {
      await page.mouse.wheel(0, 4000);
      await page.waitForTimeout(80);
      await page.mouse.wheel(0, -150);
      await page.waitForTimeout(80);
    }
  }

  // Page 2's before= request — scroll fast and repeatedly while it's held.
  await scrollFastRepeatedly();
  await expect.poll(() => beforeRequests, { timeout: 8000 }).toBe(1);
  await scrollFastRepeatedly(); // keep trying to provoke a second request
  expect(maxInFlight).toBe(1); // THEN: never more than one in flight
  expect(beforeRequests).toBe(1); // THEN: still only the one request
  pendingReleases.shift()?.();

  const eighthDayBack = addDays(jumpTo, -8);
  await expect(page.getByText(dateLineEn(eighthDayBack), { exact: true })).toBeVisible({ timeout: 5000 }); // older days appear

  // Page 3's before= request — same again.
  await scrollFastRepeatedly();
  await expect.poll(() => beforeRequests, { timeout: 8000 }).toBe(2);
  await scrollFastRepeatedly();
  expect(maxInFlight).toBe(1);
  pendingReleases.shift()?.();

  await expect(page.getByText(`DoneYet started on ${dateLineEn(day0)}`)).toBeVisible({ timeout: 5000 });
});

test('family member — given the next History page fails to load, the days already shown stay, and Try again loads older days', async ({
  isolatedServer, page,
}) => {
  // contract, Outside dependencies: "History load fails (PC, tunnel, or
  // internet down) -> the offline card with 'Try again' shows below loaded days."
  const { url, familyKey, setNow } = isolatedServer;
  const day0 = familyToday();
  await setNow(familyMs(day0, 6, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  await createChore(page, url, dailyChoreFields({ name: uniqueName('OfflinePageChore'), slots: [{ time: '08:00' }] }));

  const jumpTo = addDays(day0, 10);
  await setNow(familyMs(jumpTo, 7, 0));

  await page.reload();
  await historyButton(page).click();
  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });

  let aborted = false;
  await page.route('**/api/history**', async (route) => {
    const reqUrl = route.request().url();
    if (!aborted && reqUrl.includes('before=')) {
      aborted = true;
      await route.abort();
      return;
    }
    await route.continue();
  });

  for (let i = 0; i < 10 && !aborted; i += 1) {
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(200);
  }
  expect(aborted).toBe(true);

  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible(); // THEN: loaded days stay visible
  await expect(page.getByText("Can't reach DoneYet")).toBeVisible({ timeout: 5000 }); // offline.title
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();

  const eighthDayBack = addDays(jumpTo, -8);
  await expect(page.getByText(dateLineEn(eighthDayBack), { exact: true })).toHaveCount(0); // not loaded yet

  await page.unroute('**/api/history**');
  await page.getByRole('button', { name: 'Try again' }).click();

  await expect(page.getByText(dateLineEn(eighthDayBack), { exact: true })).toBeVisible({ timeout: 8000 }); // THEN: older days load
});

test('family member — given History requests are failing, tapping a chore chip keeps the chip row and Try again showing, and "All" stays tappable', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day0 = familyToday();
  await setNow(familyMs(day0, 6, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  const choreName = uniqueName('FilterOfflineChore');
  await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '07:00' }] }));

  await setNow(familyMs(addDays(day0, 3), 6, 0));

  await page.reload();
  await historyButton(page).click();
  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });
  const chip = page.getByRole('button', { name: choreName, exact: true });
  await expect(chip).toBeVisible();

  let historyRequests = 0;
  await page.route('**/api/history**', async (route) => {
    historyRequests += 1;
    await route.abort();
  });

  await chip.click(); // WHEN: I tap a chore chip and it fails

  await expect(page.getByRole('group', { name: 'Filter by chore' })).toBeVisible(); // THEN: chip row stays visible
  await expect(chip).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 5000 });
  await expect.poll(() => historyRequests).toBeGreaterThanOrEqual(1);

  const before = historyRequests;
  await page.getByRole('button', { name: 'All', exact: true }).click(); // THEN: "All" is still tappable
  await expect.poll(() => historyRequests).toBeGreaterThan(before); // the tap actually sent a request
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible({ timeout: 5000 });
});

test('family member — the History filter resets to "All" when I leave and reopen History', async ({
  isolatedServer, page,
}) => {
  // contract, History: "The filter resets on leaving History (design)."
  const { url, familyKey, setNow } = isolatedServer;
  const day0 = familyToday();
  await setNow(familyMs(day0, 6, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  const choreName = uniqueName('FilterResetChore');
  await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '07:00' }] }));

  await setNow(familyMs(addDays(day0, 3), 6, 0));

  await page.reload();
  await historyButton(page).click();
  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });

  const chip = page.getByRole('button', { name: choreName, exact: true });
  await chip.click(); // GIVEN: I pick a chore chip
  await expect(chip).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 });

  await page.getByRole('button', { name: 'Today', exact: true }).click(); // WHEN: I go back to Today

  const historyUrls: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/history')) historyUrls.push(req.url());
  });

  await historyButton(page).click(); // WHEN: I open History again

  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true'); // THEN: "All" is selected
  await expect.poll(() => historyUrls.length).toBeGreaterThanOrEqual(1);
  expect(historyUrls.every((requestUrl) => !requestUrl.includes('choreId='))).toBe(true); // THEN: no choreId on the request
});

test('family member — given a chore due at 00:00, the reminder arrives at 00:00 and the late alert arrives at 01:00', async ({
  isolatedServer, browser, pushInbox,
}) => {
  // contract, Edge cases > Fields: "A slot at 00:00 -> reminder at the first
  // tick of the day; late at 01:00."
  const { url, familyKey, setNow } = isolatedServer;
  const dayBefore = familyToday();
  const day = addDays(dayBefore, 1);
  await setNow(familyMs(dayBefore, 22, 0)); // GIVEN: the chore exists well before midnight

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const choreName = uniqueName('MidnightChore');
  const emoji = '🌙';
  const created = await createChore(setupPage, url, dailyChoreFields({ name: choreName, emoji, slots: [{ time: '00:00' }] }));
  expect(created.status).toBe(201);
  await contextSetup.close();

  const contextListener = await browser.newContext();
  const pageListener = await contextListener.newPage();
  const listenerName = uniqueName('Listener');
  await stubPushManagerSubscribe(pageListener, pushInbox, listenerName);
  await joinAsNewMember(pageListener, url, familyKey, listenerName);
  await registerPushSubscription(pageListener, pushInbox, listenerName);

  await setNow(familyMs(day, 0, 0)); // WHEN: it turns 00:00

  const reminder = await pushInbox.waitForMessage((m) => m.payload.body.includes(choreName));
  expect(reminder.payload.body).toBe(reminderText('en', emoji, choreName, '0:00')); // THEN: the reminder arrives

  await setNow(familyMs(day, 1, 0)); // WHEN: it turns 01:00

  const late = await pushInbox.waitForMessage((m) => m.payload.body.includes(choreName) && m.payload.body.startsWith('⚠️'));
  expect(late.payload.body).toBe(lateText('en', emoji, choreName, '0:00')); // THEN: the late alert arrives

  await contextListener.close();
});
