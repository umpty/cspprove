import { expect, test } from '@playwright/test';

test('stops', async ({ page }) => {
  await page.goto('/stops');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('stops');
});
