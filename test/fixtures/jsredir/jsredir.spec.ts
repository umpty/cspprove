import { expect, test } from '@playwright/test';

test('a script of the site that redirects to another origin', async ({ page }) => {
  await page.goto('/jsredir');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('jsredir');
});
