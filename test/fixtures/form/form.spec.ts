import { expect, test } from '@playwright/test';

test('a form that signs in and is sent on', async ({ page }) => {
  await page.goto('/form');
  await page.click('#go');
  await expect(page.locator('#t')).toHaveText('in');
  await page.waitForLoadState('load');
});
