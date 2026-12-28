import { expect, test } from '@playwright/test';

test('a page with a nonce of its own for each load', async ({ page }) => {
  await page.goto('/nonce-fresh');
  await expect(page.locator('#t')).toHaveAttribute('data-ran', '1');
});
