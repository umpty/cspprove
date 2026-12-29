import { expect, test } from '@playwright/test';

test('obj', async ({ page }) => {
  await page.goto('/obj');
  await page.waitForLoadState('load');
  await expect(page.locator('#t')).toHaveText('obj');
});
