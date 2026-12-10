import { test, expect } from './fixtures';
import { sharedFamilyKey, uniqueName, joinAsNewMember, DOG, slotSwitch, slotRow, dismissInstallGuideIfShown } from './helpers/family';
import { seedDogChore } from './helpers/server';
import { familyMs, familyTime } from './helpers/family-time';

// User story: "As a family member, I can mark the dog's morning or evening
// feed with one tap, so that nobody feeds him twice."

test('mark — given the morning feed is not done, tapping it at any time that day shows my name, color or emoji, and time', async ({
  isolatedServer,
  page,
}) => {
  const { url, familyKey, setNow, dataDir } = isolatedServer;
  seedDogChore(dataDir);
  const tapMs = familyMs('2026-02-03', 11, 30);
  await setNow(tapMs);
  await joinAsNewMember(page, url, familyKey, uniqueName('Tapper'));
  await page.reload();

  await slotSwitch(page, DOG, '7:00').click();

  // Design frame 06: your own mark shows as "Done by you" (not your literal
  // name) plus your avatar's color/emoji and the time.
  await expect(page.getByText('Done by you')).toBeVisible();
  await expect(page.getByText(`at ${familyTime(tapMs)}`)).toBeVisible();
});

test('mark — given another member marked it a moment before me, my tap shows "Already done by <name>"', async ({
  isolatedServer,
  browser,
}) => {
  const { url, familyKey, dataDir } = isolatedServer;
  seedDogChore(dataDir);

  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  const nameA = uniqueName('RaceA');
  await joinAsNewMember(pageA, url, familyKey, nameA);

  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  const nameB = uniqueName('RaceB');
  await joinAsNewMember(pageB, url, familyKey, nameB);

  // Block the live stream on both pages so neither learns about the other's
  // mark early over SSE — the story is about a tap that arrives at the
  // server after the other member's, not about whichever page's screen
  // updates first. Reload after installing the route: an EventSource that's
  // already open (from each page's own join, above) keeps running even
  // after `route()` is added, so only a fresh connection is actually
  // blocked. The reload's own /api/today refetch also means both pages
  // already know about each other's name before the race, since by now
  // both have joined.
  await pageA.route('**/api/events', (route) => route.abort());
  await pageB.route('**/api/events', (route) => route.abort());
  await Promise.all([pageA.reload(), pageB.reload()]);

  await Promise.all([slotSwitch(pageA, DOG, '7:00').click(), slotSwitch(pageB, DOG, '7:00').click()]);

  await Promise.race([
    pageA.getByText('Done by you').waitFor(),
    pageB.getByText('Done by you').waitFor(),
  ]);
  const aWon = await pageA.getByText('Done by you').isVisible();
  const loserPage = aWon ? pageB : pageA;
  const winnerName = aWon ? nameA : nameB;

  await expect(loserPage.getByText(`Already done by ${winnerName}`)).toBeVisible();

  await contextA.close();
  await contextB.close();
});

test('mark — given my device has no internet, tapping a feed shows "Not saved — no connection" and the feed stays not done', async ({
  page,
  context,
}) => {
  const key = sharedFamilyKey();
  await joinAsNewMember(page, '', key, uniqueName('Offline'));
  await dismissInstallGuideIfShown(page);

  await context.setOffline(true);
  await slotSwitch(page, DOG, '7:00').click();
  await expect(page.getByText('Not saved — no connection')).toBeVisible();

  await context.setOffline(false);
  await expect(slotRow(page, DOG, '7:00').getByText('Not done yet')).toBeVisible();
});
