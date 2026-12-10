import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { familyMs } from '../helpers/family-time';
import { apiCall, createChore, dailyChoreFields, patchChore, getToday } from './helpers';

// User story: "As a manager, I can edit every part of a chore, so that a
// changed routine needs no delete and re-add."

test('manager — given a slot was marked today, editing the chore keeps that mark with its slot', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = '2026-05-12';
  await setNow(familyMs(day, 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const created = await createChore(page, url, dailyChoreFields({ slots: [{ time: '08:00' }] }));
  expect(created.status).toBe(201); // GIVEN: chore exists
  const choreId = created.json.chore?.id;
  const slotId = created.json.chore?.slots?.[0]?.id;
  expect(typeof slotId).toBe('number');

  const marked = await apiCall(page, 'PUT', `${url}/api/marks/${day}/${slotId}`);
  expect(marked.status).toBe(201); // GIVEN: the slot was marked today

  const edited = await patchChore(page, url, choreId, { name: uniqueName('RenamedChore') });
  expect(edited.status).toBe(200); // WHEN: I edit the chore

  const today = await getToday(page, url);
  const chore = today.json.chores?.find((c: { id: number }) => c.id === choreId);
  const slot = chore?.slots?.find((s: { id: number }) => s.id === slotId);
  expect(slot?.mark).not.toBeNull();
});

test('manager — given I remove a slot that holds marks, saving keeps those marks in the records', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day = '2026-05-13';
  await setNow(familyMs(day, 8, 0));
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  const created = await createChore(
    page,
    url,
    dailyChoreFields({ slots: [{ time: '08:00' }, { time: '20:00' }] }),
  );
  expect(created.status).toBe(201); // GIVEN: chore exists with two slots
  const choreId = created.json.chore?.id;
  const morningSlotId = created.json.chore?.slots?.find((s: { time: string }) => s.time === '08:00')?.id;
  expect(typeof morningSlotId).toBe('number');

  const marked = await apiCall(page, 'PUT', `${url}/api/marks/${day}/${morningSlotId}`);
  expect(marked.status).toBe(201); // GIVEN: the 08:00 slot was marked

  // Save with the 08:00 slot missing from the list — it gets removed.
  const removed = await patchChore(page, url, choreId, { slots: [{ time: '20:00' }] });
  expect(removed.status).toBe(200); // WHEN: I save without that slot

  const afterRemove = await getToday(page, url);
  const choreAfterRemove = afterRemove.json.chores?.find((c: { id: number }) => c.id === choreId);
  expect(choreAfterRemove?.slots?.some((s: { time: string }) => s.time === '08:00')).toBe(false);

  // Bringing the same time back (contract: "Slots on edit") revives the
  // removed slot together with its old marks — the observable proof that
  // the mark was kept in the records, not thrown away.
  const revived = await patchChore(page, url, choreId, {
    slots: [{ time: '20:00' }, { time: '08:00' }],
  });
  expect(revived.status).toBe(200);

  const afterRevive = await getToday(page, url);
  const choreAfterRevive = afterRevive.json.chores?.find((c: { id: number }) => c.id === choreId);
  const revivedSlot = choreAfterRevive?.slots?.find((s: { time: string }) => s.time === '08:00');
  expect(revivedSlot?.id).toBe(morningSlotId);
  expect(revivedSlot?.mark).not.toBeNull();
});
