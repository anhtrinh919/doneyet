import { test, expect } from './fixtures';
import { SHARED_BASE_URL } from './helpers/shared-server';
import { sharedFamilyKey, uniqueName, joinAsNewMember, dismissInstallGuideIfShown, DOG } from './helpers/family';

// User story: "As a family member, I can use DoneYet in Vietnamese or
// English, so that I read it in my own language."

test('language — given my phone is set to Vietnamese, first opening DoneYet shows every screen in Vietnamese', async ({
  browser,
}) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({ baseURL: SHARED_BASE_URL, locale: 'vi-VN' });
  const page = await context.newPage();
  await page.goto(`/join/${key}`);
  await expect(page.getByRole('heading', { name: 'Bạn là ai?' })).toBeVisible();
  await context.close();
});

test('language — given I switch to English in settings, opening any screen uses English', async ({
  browser,
}) => {
  const key = sharedFamilyKey();
  const context = await browser.newContext({ baseURL: SHARED_BASE_URL, locale: 'vi-VN' });
  const page = await context.newPage();
  const name = uniqueName('ViToEn');
  await joinAsNewMember(page, '', key, name, 'vi');
  await expect(page.getByRole('heading', { name: 'Hôm nay' })).toBeVisible();
  await dismissInstallGuideIfShown(page);

  await page.getByRole('button', { name: /Settings|Cài đặt/ }).click();
  await page.getByRole('button', { name: 'English' }).click();

  await page.getByRole('button', { name: /^(Today|Hôm nay)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  await context.close();
});

test(`language — given either language, ${DOG} shows exactly as typed`, async ({
  browser,
}) => {
  const key = sharedFamilyKey();

  const enContext = await browser.newContext({ baseURL: SHARED_BASE_URL, locale: 'en-US' });
  const enPage = await enContext.newPage();
  await joinAsNewMember(enPage, '', key, uniqueName('DogEn'), 'en');
  await expect(enPage.getByText(DOG, { exact: true })).toBeVisible();
  await enContext.close();

  const viContext = await browser.newContext({ baseURL: SHARED_BASE_URL, locale: 'vi-VN' });
  const viPage = await viContext.newPage();
  await joinAsNewMember(viPage, '', key, uniqueName('DogVi'), 'vi');
  await expect(viPage.getByText(DOG, { exact: true })).toBeVisible();
  await viContext.close();
});
