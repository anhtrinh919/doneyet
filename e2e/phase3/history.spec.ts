import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { addDaysISO, familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, deleteChore, getToday, patchChore, removeMember } from '../phase2/helpers';
import { dateLineEn, historyButton, historyRow, familyToday } from './helpers';

// User story: "As a family member, I can read the history of past days, so
// that I can settle 'did anyone feed him yesterday?'"

test('family member — given I tap the clock button beside the gear on Today, when History opens, then it shows yesterday first, and older days load as I scroll', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day0 = familyToday(); // GIVEN: the family's start date — clock set before the first join
  await setNow(familyMs(day0, 6, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  await createChore(page, url, dailyChoreFields({ name: uniqueName('HistoryChore'), slots: [{ time: '08:00' }] }));

  const jumpTo = addDaysISO(day0, 10);
  await setNow(familyMs(jumpTo, 7, 0)); // 10 days pass, nobody marks anything — 10 past days of history

  await page.reload();
  await historyButton(page).click(); // WHEN: I tap the clock button

  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible({ timeout: 5000 });
  await expect(page.getByText('Yesterday', { exact: true })).toBeVisible(); // THEN: it shows yesterday first

  const eighthDayBack = addDaysISO(jumpTo, -8); // outside the first 7-date page
  const eighthDayLine = dateLineEn(eighthDayBack);
  await expect(page.getByText(eighthDayLine, { exact: true })).toHaveCount(0); // not loaded yet

  let historyRequests = 0;
  page.on('response', (resp) => {
    if (resp.request().method() === 'GET' && resp.url().includes('/api/history')) historyRequests += 1;
  });
  for (let i = 0; i < 10 && historyRequests < 1; i += 1) {
    await page.mouse.wheel(0, 4000);
    await page.waitForTimeout(300);
  }

  await expect(page.getByText(eighthDayLine, { exact: true })).toBeVisible({ timeout: 8000 }); // THEN: older days load as I scroll
});

test('family member — past slots show who did them and when, nobody did it, or paused, without late tags', async ({
  isolatedServer, browser,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day1 = addDaysISO(familyToday(), 1);
  const day2 = addDaysISO(day1, 1);
  await setNow(familyMs(day1, 6, 0));

  const contextMarker = await browser.newContext();
  const pageMarker = await contextMarker.newPage();
  const markerName = uniqueName('Marker');
  await joinAsNewMember(pageMarker, url, familyKey, markerName);
  await dismissInstallGuideIfShown(pageMarker);

  const doneChore = uniqueName('DoneChore');
  const lateChore = uniqueName('LateDoneChore');
  const notDoneChore = uniqueName('NotDoneChore');
  const pausedChore = uniqueName('PausedChore');

  const doneCreated = await createChore(pageMarker, url, dailyChoreFields({ name: doneChore, slots: [{ time: '07:00' }] }));
  const lateCreated = await createChore(pageMarker, url, dailyChoreFields({ name: lateChore, slots: [{ time: '08:00' }] }));
  await createChore(pageMarker, url, dailyChoreFields({ name: notDoneChore, slots: [{ time: '09:00' }] }));
  const pausedCreated = await createChore(pageMarker, url, dailyChoreFields({ name: pausedChore, slots: [{ time: '10:00' }] }));
  const pausedResult = await patchChore(pageMarker, url, pausedCreated.json.chore.id, { paused: true, pausedUntil: null });
  expect(pausedResult.status).toBe(200);

  await setNow(familyMs(day1, 7, 5));
  const doneMark = await apiCall(pageMarker, 'PUT', `${url}/api/marks/${day1}/${doneCreated.json.chore.slots[0].id}`);
  expect(doneMark.status).toBe(201); // GIVEN: done on time

  await setNow(familyMs(day1, 9, 10)); // past 8:00's late time (9:00)
  const lateMark = await apiCall(pageMarker, 'PUT', `${url}/api/marks/${day1}/${lateCreated.json.chore.slots[0].id}`);
  expect(lateMark.status).toBe(201); // GIVEN: done late

  await setNow(familyMs(day2, 6, 0)); // GIVEN: day1 is now a past day

  const contextChecker = await browser.newContext();
  const pageChecker = await contextChecker.newPage();
  await joinAsNewMember(pageChecker, url, familyKey, uniqueName('Checker'));
  await dismissInstallGuideIfShown(pageChecker);
  await historyButton(pageChecker).click();
  await expect(pageChecker.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });

  await expect(historyRow(pageChecker, doneChore)).toContainText('7:00');
  await expect(historyRow(pageChecker, doneChore)).toContainText(markerName);
  await expect(historyRow(pageChecker, doneChore)).toContainText('7:05');
  await expect(historyRow(pageChecker, doneChore)).not.toContainText(/late/i);

  await expect(historyRow(pageChecker, lateChore)).toContainText('8:00');
  await expect(historyRow(pageChecker, lateChore)).toContainText('9:10');
  await expect(historyRow(pageChecker, lateChore).locator('.late-pill, .late-mark')).toHaveCount(0);

  await expect(historyRow(pageChecker, notDoneChore)).toContainText('9:00');
  await expect(historyRow(pageChecker, notDoneChore)).toContainText('Nobody did it');

  await expect(historyRow(pageChecker, pausedChore)).toContainText('10:00');
  await expect(historyRow(pageChecker, pausedChore)).toContainText('Paused');

  await contextMarker.close();
  await contextChecker.close();
});

test('family member — given a chore was deleted or a member was removed, when I read an earlier day, then that chore and that member\'s name still show', async ({
  isolatedServer, browser,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day1 = addDaysISO(familyToday(), 1);
  const day2 = addDaysISO(day1, 1);
  await setNow(familyMs(day1, 7, 0));

  const contextPapa = await browser.newContext();
  const pagePapa = await contextPapa.newPage();
  await joinAsNewMember(pagePapa, url, familyKey, uniqueName('Papa'));

  const contextMember = await browser.newContext();
  const pageMember = await contextMember.newPage();
  const memberName = uniqueName('GoneMember');
  await joinAsNewMember(pageMember, url, familyKey, memberName);
  await dismissInstallGuideIfShown(pageMember);

  const choreName = uniqueName('DeletedChore');
  const created = await createChore(pagePapa, url, dailyChoreFields({ name: choreName, slots: [{ time: '07:00' }] }));
  expect(created.status).toBe(201);
  const slotId = created.json.chore.slots[0].id;
  const marked = await apiCall(pageMember, 'PUT', `${url}/api/marks/${day1}/${slotId}`);
  expect(marked.status).toBe(201); // GIVEN: the removed member marked it

  const memberToday = await getToday(pageMember, url);
  const memberId = memberToday.json.me.memberId;

  const deleted = await deleteChore(pagePapa, url, created.json.chore.id);
  expect(deleted.status).toBe(204); // GIVEN: the chore was deleted
  const removed = await removeMember(pagePapa, url, memberId);
  expect(removed.status).toBe(204); // GIVEN: the member was removed

  await setNow(familyMs(day2, 6, 0));

  const contextChecker = await browser.newContext();
  const pageChecker = await contextChecker.newPage();
  await joinAsNewMember(pageChecker, url, familyKey, uniqueName('Checker'));
  await dismissInstallGuideIfShown(pageChecker);
  await historyButton(pageChecker).click(); // WHEN: I read an earlier day

  await expect(pageChecker.getByText('Yesterday', { exact: true })).toBeVisible({ timeout: 5000 });
  await expect(historyRow(pageChecker, choreName)).toContainText(memberName); // THEN: both still show

  await contextPapa.close();
  await contextMember.close();
  await contextChecker.close();
});
