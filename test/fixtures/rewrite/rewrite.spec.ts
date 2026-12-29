import { expect, test } from '@playwright/test';

test('rewrite', async ({ page }) => {
  await page.goto('/rewrite');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('rewrite');
});
