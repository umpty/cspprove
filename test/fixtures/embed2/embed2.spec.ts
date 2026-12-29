import { expect, test } from '@playwright/test';

test('embed2', async ({ page }) => {
  await page.goto('/embed2');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('embed2');
});
