import { expect, test } from '@playwright/test';

test('shared', async ({ page }) => {
  await page.goto('/shared');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('shared');
});
