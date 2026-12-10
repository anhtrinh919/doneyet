import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, patchChore, getToday } from './helpers';

// User story: "As a manager, I can pause a chore until a date, or until I
// resume it, so that the list matches real life."

test('manager — given I pause a chore until 5 October, Today shows it greyed at the bottom reading "Paused until 5 Oct"', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-20', 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const created = await createChore(page, url, dailyChoreFields({ name: uniqueName('PauseUntilDate') }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const choreId = created.json.chore?.id;

  const paused = await patchChore(page, url, choreId, { paused: true, pausedUntil: '2026-10-05' });
  expect(paused.status).toBe(200); // WHEN: I pause it until 5 October

  await page.reload();
  await expect(page.getByText('Paused until 5 Oct')).toBeVisible({ timeout: 5000 });
});

test('manager — given a chore is paused, a member tapping it marks nothing', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = '2026-09-21';
  await setNow(familyMs(day, 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const created = await createChore(
    page,
    url,
    dailyChoreFields({ name: uniqueName('PausedNoMark'), slots: [{ time: '08:00' }] }),
  );
  expect(created.status).toBe(201); // GIVEN: chore exists
  const choreId = created.json.chore?.id;
  const slotId = created.json.chore?.slots?.[0]?.id;

  const paused = await patchChore(page, url, choreId, { paused: true, pausedUntil: null });
  expect(paused.status).toBe(200); // GIVEN: chore is paused

  const tapAttempt = await apiCall(page, 'PUT', `${url}/api/marks/${day}/${slotId}`);
  expect(tapAttempt.status).toBe(409);
  expect(tapAttempt.json?.error?.code).toBe('CHORE_PAUSED');

  const today = await getToday(page, url);
  const chore = today.json.chores?.find((c: { id: number }) => c.id === choreId);
  const slot = chore?.slots?.find((s: { id: number }) => s.id === slotId);
  expect(slot?.mark).toBeNull();
});

test('manager — given the pause date passes, Today shows the chore back in its normal place', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  await setNow(familyMs('2026-09-22', 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const created = await createChore(page, url, dailyChoreFields({ name: uniqueName('BackOnTime') }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const choreId = created.json.chore?.id;

  const paused = await patchChore(page, url, choreId, { paused: true, pausedUntil: '2026-09-23' });
  expect(paused.status).toBe(200); // GIVEN: paused until 23 September

  await setNow(familyMs('2026-09-23', 8, 0)); // the pause date itself
  const today = await getToday(page, url);
  const chore = today.json.chores?.find((c: { id: number }) => c.id === choreId);
  expect(chore?.pause).toBeNull();
  expect(chore?.dueToday).toBe(true);
});
