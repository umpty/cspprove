import { expect, test } from '@playwright/test';

test('checkout loads the payment script', async ({ page }) => {
  await page.goto('/checkout');
  await expect(page.locator('#t')).toHaveAttribute('data-pay', '1');
});
