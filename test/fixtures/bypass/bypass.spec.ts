import { expect, test } from '@playwright/test';

test.use({ bypassCSP: true });

test('checkout, with a script that asks to bypass the policy', async ({ page }) => {
  await page.goto('/checkout');
  await expect(page.locator('#t')).toHaveAttribute('data-pay', '1');
});
