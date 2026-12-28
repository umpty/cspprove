import { expect, test } from '@playwright/test';

test('shop loads its library from the cdn', async ({ page }) => {
  await page.goto('/shop');
  await expect(page.locator('#t')).toHaveAttribute('data-cdn', '1');
});
