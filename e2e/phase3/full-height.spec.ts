import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { addDaysISO, familyMs } from '../helpers/family-time';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { historyButton, familyToday } from './helpers';

// User story (backlog B-2): "As a family member, I see DoneYet fill my
// iPhone screen exactly, so that it feels like a real app."

test('family member — given DoneYet is open on iPhone, when a screen\'s content fits (Today, one short chore), then the page does not scroll', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey } = isolatedServer;
  await page.setViewportSize({ width: 390, height: 844 });
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);
  await createChore(page, url, dailyChoreFields({ name: uniqueName('ShortChore') })); // GIVEN: one short chore
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();

  const fits = await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight);
  expect(fits).toBe(true); // THEN: the page does not scroll
});

test('family member — given a screen\'s content is longer than the phone (History with many days), when I scroll, then it scrolls normally, and the last item is reachable', async ({
  isolatedServer, page,
}) => {
  const { url, familyKey, setNow } = isolatedServer;
  const day0 = familyToday(); // clock set before the first join
  await setNow(familyMs(day0, 6, 0));
  await page.setViewportSize({ width: 390, height: 844 });
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  await createChore(page, url, dailyChoreFields({ name: uniqueName('LongHistoryChore'), slots: [{ time: '08:00' }] }));
  await setNow(familyMs(addDaysISO(day0, 20), 6, 0)); // GIVEN: 20 past days of history

  await page.reload();
  await historyButton(page).click();
  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible({ timeout: 5000 });

  await expect(page.locator('.history-day').first()).toBeVisible({ timeout: 5000 }); // history has loaded

  await expect.poll(
    () => page.evaluate(() => document.scrollingElement!.scrollHeight > window.innerHeight),
    { timeout: 5000 },
  ).toBe(true); // it really needs to scroll, unlike the fits-on-screen story

  const started = page.getByText('DoneYet started on', { exact: false });
  await expect.poll(async () => {
    if (await started.isVisible()) return true;
    await page.mouse.wheel(0, 6000); // WHEN: I scroll
    return false;
  }, { timeout: 10_000, intervals: [300] }).toBe(true);

  await expect(started).toBeVisible({ timeout: 5000 });
  await started.scrollIntoViewIfNeeded();
  await expect(started).toBeVisible(); // THEN: the last item is reachable
});
