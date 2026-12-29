import { expect, test } from '@playwright/test';

test('a worker that has a script of the site', async ({ page }) => {
  await page.goto('/workerurl');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('workerurl');
});
