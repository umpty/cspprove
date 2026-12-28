import { expect, test } from '@playwright/test';

test('silent page shows its heading', async ({ page }) => {
  await page.goto('/silent');
  await expect(page.locator('#t')).toHaveText('silent');
});
