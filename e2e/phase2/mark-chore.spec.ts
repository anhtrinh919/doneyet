import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown, slotSwitch, slotRow } from '../helpers/family';
import { familyMs, familyTime } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, getToday } from './helpers';

// User story: "As a family member, I can mark any slot of any chore done,
// so that nobody does it twice."

test('family member — given a slot is not done, tapping it any time that day shows my name and the time', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = '2026-06-10';
  const tapMs = familyMs(day, 14, 30); // well outside the slot's own 8:00 time
  await setNow(tapMs);
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const name = uniqueName('AnyTimeChore');
  const created = await createChore(page, url, dailyChoreFields({ name, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists, slot not done

  await page.reload();
  const card = page.locator('.chore-card, [data-testid="chore-card"]').filter({ hasText: name });
  await card.getByRole('switch').click({ timeout: 5000 });

  await expect(card.getByText('Done by you')).toBeVisible({ timeout: 5000 });
  await expect(card.getByText(familyTime(tapMs))).toBeVisible({ timeout: 5000 });
});

test('family member — given I just marked a slot, an older refresh landing late never flashes it back to not done (B-1)', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const name = uniqueName('B1Chore');
  const created = await createChore(page, url, dailyChoreFields({ name, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists

  // Count the app's own GET /api/today calls so we can wait out the boot
  // fetch and the live stream's own `open`-triggered refetch before arming
  // our interception below — we must not catch either of those.
  let todayGets = 0;
  page.on('response', (resp) => {
    if (resp.request().method() === 'GET' && resp.url().includes('/api/today')) todayGets++;
  });

  await page.reload();
  const card = page.locator('.chore-card, [data-testid="chore-card"]').filter({ hasText: name });
  await expect(card).toBeVisible({ timeout: 5000 });
  await expect.poll(() => todayGets, { timeout: 5000 }).toBeGreaterThanOrEqual(2);

  // Hold the app's OWN next GET /api/today in flight across the tap: capture
  // its real reply at request time (stale — slot not done yet), then release
  // it late. Bounded delay (never an externally-resolved promise), so this
  // can never hang. Limited to the one request this test drives.
  let onCaptured: () => void;
  const captured = new Promise<void>((resolve) => { onCaptured = resolve; });
  let onHandled: () => void;
  const handled = new Promise<void>((resolve) => { onHandled = resolve; });
  await page.route('**/api/today', async (route) => {
    const resp = await route.fetch(); // the real, stale (not-done) reply
    onCaptured();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fulfill({ response: resp });
    onHandled();
  }, { times: 1 });

  // Drive the app's real refetch path — the one the contract's B-1 sequence
  // diagram describes — instead of faking a fetch the app never reads: an
  // unrelated write fires the server's `changed` event over SSE, and
  // app.tsx's own listener for it is what calls refetchToday().
  const unrelated = await createChore(page, url, dailyChoreFields({ name: uniqueName('Unrelated') }));
  expect(unrelated.status).toBe(201);
  await captured; // the stale GET has now hit the server and is held

  await card.getByRole('switch').click({ timeout: 5000 });
  await expect(card.getByText('Done by you')).toBeVisible({ timeout: 5000 });

  await handled; // the held stale reply has now been delivered to the app
  await page.waitForTimeout(500); // settle: let a discarded reply's own re-fetch land

  await expect(card.getByText('Done by you')).toBeVisible();
  await expect(card.getByText('Not done yet')).toHaveCount(0);
});

test('family member — given two members tap the same slot at once, the first wins and the second sees who did it', async ({
  isolatedServer,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;

  const contextSetup = await browser.newContext();
  const setupPage = await contextSetup.newPage();
  await joinAsNewMember(setupPage, url, familyKey, uniqueName('Papa'));
  const name = uniqueName('RaceChore');
  const created = await createChore(setupPage, url, dailyChoreFields({ name, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const slotId = created.json.chore?.slots?.[0]?.id;
  // A second chore, only for the on-screen check below, so it never shares
  // a slot with the raw-API race above.
  const uiName = uniqueName('UIRaceChore');
  const uiCreated = await createChore(setupPage, url, dailyChoreFields({ name: uiName, slots: [{ time: '09:00' }] }));
  expect(uiCreated.status).toBe(201); // GIVEN: chore exists
  const date = (await getToday(setupPage, url)).json.date;
  await contextSetup.close();

  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  const nameA = uniqueName('RaceA');
  await joinAsNewMember(pageA, url, familyKey, nameA);
  await dismissInstallGuideIfShown(pageA);

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  const nameB = uniqueName('RaceB');
  await joinAsNewMember(pageB, url, familyKey, nameB);
  await dismissInstallGuideIfShown(pageB);

  const [resultA, resultB] = await Promise.all([
    apiCall(pageA, 'PUT', `${url}/api/marks/${date}/${slotId}`),
    apiCall(pageB, 'PUT', `${url}/api/marks/${date}/${slotId}`),
  ]);

  const winner = resultA.status === 201 ? resultA : resultB;
  const loser = resultA.status === 201 ? resultB : resultA;
  expect(winner.status).toBe(201); // GIVEN/WHEN: one tap wins
  expect(loser.status).toBe(409);
  expect(loser.json?.error?.code).toBe('ALREADY_MARKED');
  expect(loser.json?.mark?.memberId).toBe(winner.json?.mark?.memberId);

  // THEN, on screen: the same race, but driven through each member's own
  // slot switch (not a raw API call), on the second chore so it can't ever
  // be pre-marked by the check above. Both taps fire together
  // (Promise.all) so this is a real collision, not two sequential taps.
  const switchA = slotSwitch(pageA, uiName, '9:00');
  const switchB = slotSwitch(pageB, uiName, '9:00');
  await expect(switchA).toBeVisible({ timeout: 5000 });
  await expect(switchB).toBeVisible({ timeout: 5000 });
  // Hold both pages' GET /api/today until the toast is seen. Otherwise the
  // winner's SSE `changed` refetch can land first and show the slot as taken
  // on the loser's page, so its tap only shakes the row (no PUT, no toast).
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  for (const p of [pageA, pageB]) {
    await p.route('**/api/today', async (route) => { await gate; await route.continue().catch(() => {}); });
  }
  await Promise.all([switchA.click({ timeout: 5000 }), switchB.click({ timeout: 5000 })]);

  // The loser's page shows a toast (BR-35: it auto-hides after 4s, so this
  // has to be caught promptly, not after the slower row checks below).
  // Poll both pages together — only one of them will ever show it.
  let loserIsA: boolean | undefined;
  let toastTitle = '';
  await expect.poll(async () => {
    if (await pageA.locator('.toast').isVisible()) { loserIsA = true; toastTitle = (await pageA.locator('.toast-title').textContent()) ?? ''; return true; }
    if (await pageB.locator('.toast').isVisible()) { loserIsA = false; toastTitle = (await pageB.locator('.toast-title').textContent()) ?? ''; return true; }
    return false;
  }, { timeout: 3000 }).toBe(true);
  release();

  const uiWinnerName = loserIsA ? nameB : nameA;
  const [winnerPage, loserPage] = loserIsA ? [pageB, pageA] : [pageA, pageB];
  expect(toastTitle).toBe(`Already done by ${uiWinnerName}`); // THEN: the loser is told who did it

  const winnerRow = slotRow(winnerPage, uiName, '9:00');
  const loserRow = slotRow(loserPage, uiName, '9:00');
  await expect(winnerRow.getByText('Done by you')).toBeVisible({ timeout: 5000 }); // THEN: the winner sees its own tap won
  await expect(loserRow.getByText(`Done by ${uiWinnerName}`)).toBeVisible({ timeout: 5000 }); // THEN: the loser's row names the winner too

  await contextA.close();
  await contextB.close();
});
