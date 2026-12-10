import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, deleteChore, getToday } from './helpers';

// User story: "As a manager, I can delete a chore, so that a finished
// routine leaves Today."
// Given I delete a chore, when members open Today, then it is gone, and
// its past marks stay in the records.

test('manager — given I delete a chore, Today no longer shows it and its past marks stay in the records', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = '2026-04-15';
  await setNow(familyMs(day, 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const choreName = uniqueName('FinishedRoutine');
  const created = await createChore(page, url, dailyChoreFields({ name: choreName, slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const choreId = created.json.chore?.id;
  const slotId = created.json.chore?.slots?.[0]?.id;

  const marked = await apiCall(page, 'PUT', `${url}/api/marks/${day}/${slotId}`);
  expect(marked.status).toBe(201); // GIVEN: it has a past mark

  const deleted = await deleteChore(page, url, choreId);
  expect(deleted.status).toBe(204); // WHEN: I delete the chore

  const today = await getToday(page, url);
  expect(today.json.chores?.some((c: { id: number }) => c.id === choreId)).toBe(false);

  await page.reload();
  await expect(page.getByText(choreName)).toHaveCount(0);

  // The mark stays in the records: undo (which the contract says never
  // checks whether the chore was deleted) still finds and removes it,
  // proving it was still there to find.
  const undone = await apiCall(page, 'DELETE', `${url}/api/marks/${day}/${slotId}`);
  expect(undone.status).toBe(204);
});
