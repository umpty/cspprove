import { expect, test } from '@playwright/test';

test('written', async ({ page }) => {
  await page.goto('/written');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('written');
});
