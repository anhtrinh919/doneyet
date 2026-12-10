import { test, expect } from '@playwright/test';
import { joinAsNewMember, uniqueName, dismissInstallGuideIfShown, DOG, slotRow } from '../helpers/family';
import { familyMs } from '../helpers/family-time';
import {
  freshDataDir,
  removeDataDir,
  startServerOnDir,
  setTestNow,
  getToday,
  buildPhaseOneFile,
  type SeededServer,
} from './helpers';

// User story: "As a family member, I see the dog's feeds as the first
// chore, so that nothing I did before is lost."
// Given the dog's past feeds exist, when phase 2 starts, then they belong to
// the chore "Cho chó ăn", with slots 7:00 and 19:00.
//
// This builds a real phase-1 file directly (the exact schema a phase-1
// server would have left behind — see helpers.ts's buildPhaseOneFile,
// copied from tests/migrate.test.ts) since a phase-2 server can no longer
// write phase-1 rows through its own UI. It then starts the real server on
// that file — the literal "phase 2 starts" moment the contract's migration
// runs inside (`openDb`, on server start) — and checks through the browser
// that the past marks show under the migrated chore.

test('migration — given the dog\'s past feeds exist, when phase 2 starts, they belong to chore "Cho chó ăn" with slots 7:00 and 19:00', async ({
  page,
}) => {
  const dataDir = freshDataDir();
  let server: SeededServer | undefined;
  try {
    const familyKey = uniqueName('key').replace(/\s+/g, '');
    const day = '2026-08-11';
    const papa = { id: 1, name: uniqueName('Papa') };
    const mom = { id: 2, name: uniqueName('Mom') };
    buildPhaseOneFile(dataDir, familyKey, [papa, mom], [
      { date: day, slot: 'morning', memberId: papa.id, markedAt: familyMs(day, 7, 0) },
      { date: day, slot: 'evening', memberId: mom.id, markedAt: familyMs(day, 19, 0) },
    ]);

    // "Phase 2 starts": the real server opens this real phase-1 file for
    // the first time, running the contract's migration inside `openDb`.
    server = await startServerOnDir(dataDir);
    await setTestNow(server.url, familyMs(day, 20, 0)); // same Vietnam date, so today's marks still apply

    await joinAsNewMember(page, server.url, familyKey, uniqueName('Checker'));
    await dismissInstallGuideIfShown(page);

    await expect(slotRow(page, DOG, '7:00').getByText(`Done by ${papa.name}`)).toBeVisible();
    await expect(slotRow(page, DOG, '19:00').getByText(`Done by ${mom.name}`)).toBeVisible();

    const today = await getToday(page, server.url);
    const dog = today.json.chores?.find((c: { name: string }) => c.name === DOG);
    expect(dog).toBeTruthy();
    const times = (dog?.slots ?? []).map((s: { time: string }) => s.time).sort();
    expect(times).toEqual(['07:00', '19:00']);
    expect(dog?.slots?.every((s: { mark: unknown }) => s.mark !== null)).toBe(true);
    // Only the v7 step names the family, so this proves the file migrated all the way.
    expect(today.json.familyName).toBe('My family');
  } finally {
    server?.stop();
    removeDataDir(dataDir);
  }
});
