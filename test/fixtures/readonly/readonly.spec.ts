import { expect, test } from '@playwright/test';

test('a site that only reports', async ({ page }) => {
  await page.goto('/ro');
  await expect(page.locator('#t')).toHaveText('ro');
  await page.waitForLoadState('load');
});
