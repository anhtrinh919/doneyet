import { test, expect } from '../fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from '../helpers/family';
import { registerPushSubscription, stubPushManagerSubscribe } from '../helpers/push-inbox';
import { createChore, dailyChoreFields } from '../phase2/helpers';
import { alertsSwitch, openChoreAlerts } from './helpers';

// User story: "As a manager, I can see who cannot get alerts, so that I can
// help them turn alerts on."

test('manager — given none of a member\'s phones allows DoneYet\'s alerts, when I open Family, then 🔕 shows beside their name', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey } = isolatedServer;

  const contextManager = await browser.newContext();
  const pageManager = await contextManager.newPage();
  const managerName = uniqueName('Papa');
  await stubPushManagerSubscribe(pageManager, pushInbox, managerName);
  await joinAsNewMember(pageManager, url, familyKey, managerName);
  await registerPushSubscription(pageManager, pushInbox, managerName); // control: this member CAN get alerts
  await dismissInstallGuideIfShown(pageManager);

  const contextSilent = await browser.newContext();
  const pageSilent = await contextSilent.newPage();
  const silentName = uniqueName('NoAlertsMember');
  await joinAsNewMember(pageSilent, url, familyKey, silentName); // GIVEN: never subscribes to push, on any phone
  await dismissInstallGuideIfShown(pageSilent);

  await pageManager.reload();
  await pageManager.getByRole('button', { name: 'Settings' }).click();
  await pageManager.getByRole('button', { name: /^Family\b/ }).click(); // WHEN: I open Family

  const silentRow = pageManager.locator('.row-item').filter({ hasText: silentName });
  const managerRow = pageManager.locator('.row-item').filter({ hasText: managerName });
  await expect(silentRow.getByLabel('Alerts off')).toBeVisible({ timeout: 5000 }); // THEN: 🔕 shows beside their name
  await expect(managerRow.getByLabel('Alerts off')).toHaveCount(0); // control: the subscribed member has none

  await contextManager.close();
  await contextSilent.close();
});

test('manager — given a member only muted some chores, when I open Family, then no 🔕 shows beside their name', async ({
  isolatedServer, browser, pushInbox,
}) => {
  const { url, familyKey } = isolatedServer;

  const contextManager = await browser.newContext();
  const pageManager = await contextManager.newPage();
  const managerName = uniqueName('Papa');
  await joinAsNewMember(pageManager, url, familyKey, managerName);
  await dismissInstallGuideIfShown(pageManager);
  const choreName = uniqueName('MuteOnlyChore');
  const created = await createChore(pageManager, url, dailyChoreFields({ name: choreName }));
  expect(created.status).toBe(201);

  const contextPartial = await browser.newContext();
  const pagePartial = await contextPartial.newPage();
  const partialName = uniqueName('PartialMuter');
  await stubPushManagerSubscribe(pagePartial, pushInbox, partialName);
  await joinAsNewMember(pagePartial, url, familyKey, partialName);
  await registerPushSubscription(pagePartial, pushInbox, partialName); // GIVEN: alerts CAN reach this member
  await dismissInstallGuideIfShown(pagePartial);
  await pagePartial.reload();
  await pagePartial.getByRole('button', { name: 'Settings' }).click();
  await openChoreAlerts(pagePartial);
  await alertsSwitch(pagePartial, choreName).click(); // GIVEN: they muted one chore (not all of them)
  await expect(alertsSwitch(pagePartial, choreName)).not.toBeChecked({ timeout: 5000 });

  const contextSilent = await browser.newContext();
  const pageSilent = await contextSilent.newPage();
  const silentName = uniqueName('StillSilentMember');
  await joinAsNewMember(pageSilent, url, familyKey, silentName); // control: never subscribes at all

  await pageManager.reload();
  await pageManager.getByRole('button', { name: 'Settings' }).click();
  await pageManager.getByRole('button', { name: /^Family\b/ }).click(); // WHEN: I open Family

  const partialRow = pageManager.locator('.row-item').filter({ hasText: partialName });
  const silentRow = pageManager.locator('.row-item').filter({ hasText: silentName });
  await expect(silentRow.getByLabel('Alerts off')).toBeVisible({ timeout: 5000 }); // control: 🔕 still works generally
  await expect(partialRow.getByLabel('Alerts off')).toHaveCount(0); // THEN: no 🔕 for the partial muter

  await contextManager.close();
  await contextPartial.close();
  await contextSilent.close();
});
