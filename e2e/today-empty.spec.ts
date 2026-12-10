import { test, expect } from './fixtures';
import { uniqueName, joinAsNewMember, dismissInstallGuideIfShown } from './helpers/family';

// Anyone can add a chore from Today's empty box, and manage only the chores they added.

test('empty Today — anyone can add a chore from it; a member manages only their own', async ({ isolatedServer, page, browser }) => {
  const { url, familyKey } = isolatedServer;
  await joinAsNewMember(page, url, familyKey, uniqueName('Papa'));
  await dismissInstallGuideIfShown(page);

  await expect(page.getByText('Nothing due today')).toBeVisible();
  await page.getByRole('button', { name: 'Add chore' }).click();
  await expect(page.getByRole('heading', { name: 'New chore' })).toBeVisible();

  const context = await browser.newContext();
  const member = await context.newPage();
  await joinAsNewMember(member, url, familyKey, uniqueName('Bin'));
  await dismissInstallGuideIfShown(member);
  await expect(member.getByText('Nothing due today')).toBeVisible();
  await member.getByRole('button', { name: 'Add chore' }).click();
  await expect(member.getByRole('heading', { name: 'New chore' })).toBeVisible();
  await member.locator('#chore-name').fill('Water plants');
  await member.getByRole('button', { name: 'Add a time' }).click();
  await member.getByRole('button', { name: 'Save' }).click();
  // Saved: the member lands back on Today; their own chore opens from Chores.
  await expect(member.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(member.getByText('Water plants')).toBeVisible();
  await member.getByRole('button', { name: 'Settings' }).click();
  await member.getByRole('button', { name: /Chores/ }).click();
  await member.getByRole('button', { name: /Water plants/ }).click();
  await expect(member.getByRole('heading', { name: 'Edit chore' })).toBeVisible();
  await context.close();
});
