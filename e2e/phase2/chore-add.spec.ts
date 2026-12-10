import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { familyMs, familyDate } from '../helpers/family-time';
import { createChore, dailyChoreFields, getToday } from './helpers';

// User story: "As a manager, I can add a repeating chore, so that the
// family tracks more than the dog."

test('manager — given I add a chore with a name, emoji, note, and times, saving it shows it on Today on each day it is due', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const name = uniqueName('Tưới cây');
  const created = await createChore(
    page,
    url,
    dailyChoreFields({ name, note: 'Nửa cốc nước', slots: [{ time: '09:00' }, { time: '18:00' }] }),
  );
  expect(created.status).toBe(201); // GIVEN/WHEN: saved
  const choreId = created.json.chore?.id;
  expect(typeof choreId).toBe('number');

  const today = await getToday(page, url);
  const chore = today.json.chores?.find((c: { id: number }) => c.id === choreId);
  expect(chore).toBeTruthy();
  expect(chore.dueToday).toBe(true);

  await page.reload();
  await expect(page.getByText(name)).toBeVisible({ timeout: 5000 });
});

test('manager — given I type the chore\'s name, members reading it in either language see it exactly as typed', async ({
  isolatedServer,
  page,
  browser,
}) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const choreName = 'Tưới cây cảnh 🌿';
  const created = await createChore(page, url, dailyChoreFields({ name: choreName }));
  expect(created.status).toBe(201); // GIVEN: saved

  await page.reload();
  await expect(page.getByText(choreName)).toBeVisible({ timeout: 5000 });

  const context2 = await browser.newContext({ locale: 'vi-VN' });
  const page2 = await context2.newPage();
  await joinAsNewMember(page2, url, familyKey, uniqueName('Viewer'), 'vi');
  await expect(page2.getByText(choreName)).toBeVisible({ timeout: 5000 });
  await context2.close();
});

test('manager — given every day, chosen weekdays, every N days, or monthly on a date, the chore is due when a day matches', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const day = '2026-09-28'; // a Monday
  await setNow(familyMs(day, 8, 0));

  const daily = await createChore(page, url, dailyChoreFields({ name: uniqueName('Daily') }));
  expect(daily.status).toBe(201); // GIVEN: saved

  const weekdays = await createChore(
    page,
    url,
    dailyChoreFields({ name: uniqueName('Weekday'), schedule: { kind: 'weekdays', weekdays: [1] } }),
  );
  const everyN = await createChore(
    page,
    url,
    dailyChoreFields({ name: uniqueName('EveryN'), schedule: { kind: 'everyN', n: 3, unit: 'day' } }),
  );
  const monthly = await createChore(
    page,
    url,
    dailyChoreFields({ name: uniqueName('Monthly'), schedule: { kind: 'monthly', monthDays: [28] } }),
  );

  const today = await getToday(page, url);
  for (const created of [daily, weekdays, everyN, monthly]) {
    const choreId = created.json.chore?.id;
    const chore = today.json.chores?.find((c: { id: number }) => c.id === choreId);
    expect(chore?.dueToday).toBe(true);
  }
});

test('manager — given I pick every N days, saving the chore starts the count on the day I save it', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const day = '2026-11-02';
  const saveMs = familyMs(day, 10, 0);
  await setNow(saveMs);

  const created = await createChore(
    page,
    url,
    dailyChoreFields({ name: uniqueName('EveryNAnchor'), schedule: { kind: 'everyN', n: 5, unit: 'day' } }),
  );
  expect(created.status).toBe(201); // GIVEN: saved

  expect(created.json.chore?.schedule?.anchorDate).toBe(familyDate(saveMs));
});
