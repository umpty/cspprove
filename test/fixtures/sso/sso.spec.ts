import { expect, test } from '@playwright/test';

test('signing in at another origin and coming back', async ({ page }) => {
  await page.goto('/ext');
  await page.click('#back');
  await page.waitForURL(/\/ok/);
  await expect(page.locator('#t')).toHaveText('ok');
});
