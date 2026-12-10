import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from './helpers/family';
import { createChore, dailyChoreFields, getToday } from './phase2/helpers';
import { alertsSwitch } from './phase3/helpers';

test('settings — chore alerts sit behind one closed row that shows how many are on, and opens with a tap', async ({ isolatedServer, page }) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Anh'));
  await dismissInstallGuideIfShown(page);
  const choreName = uniqueName('FoldChore');
  expect((await createChore(page, url, dailyChoreFields({ name: choreName }))).status).toBe(201);
  const total = (await getToday(page, url)).json.chores.length as number;

  await page.reload();
  await page.getByRole('button', { name: 'Settings' }).click();
  const row = page.getByRole('button', { name: /Chore alerts/ });
  await expect(row).toHaveAttribute('aria-expanded', 'false'); // GIVEN: it starts closed
  await expect(row).toContainText(`${total} of ${total} chores on`);
  await expect(alertsSwitch(page, choreName)).toHaveCount(0);

  await row.click(); // WHEN: I tap it, the switches show
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await alertsSwitch(page, choreName).click();
  await expect(alertsSwitch(page, choreName)).not.toBeChecked({ timeout: 5000 });
  await expect(row).toContainText(`${total - 1} of ${total} chores on`); // THEN: the count follows

  await row.click(); // AND: a second tap closes it
  await expect(alertsSwitch(page, choreName)).toHaveCount(0);
});
