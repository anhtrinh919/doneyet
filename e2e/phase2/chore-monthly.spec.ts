import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { familyMs } from '../helpers/family-time';
import { createChore, dailyChoreFields, getToday } from './helpers';

// User story: "As a manager, I can pick a monthly date the month lacks, so
// that the chore still happens that month."
// Given a chore is due monthly on the 31st, when the month has 30 days,
// then it is due on the 30th.

test('manager — given a chore is due monthly on the 31st, it is due on the 30th in a 30-day month', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const created = await createChore(
    page,
    url,
    dailyChoreFields({ name: uniqueName('Monthly31'), schedule: { kind: 'monthly', monthDays: [31] } }),
  );
  expect(created.status).toBe(201); // GIVEN: saved
  const choreId = created.json.chore?.id;

  // September has 30 days.
  await setNow(familyMs('2026-09-30', 9, 0));
  const today = await getToday(page, url);
  const chore = today.json.chores?.find((c: { id: number }) => c.id === choreId);
  expect(chore?.dueToday).toBe(true);
});
