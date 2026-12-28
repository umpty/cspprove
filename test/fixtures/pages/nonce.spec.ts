import { expect, test } from '@playwright/test';

test('the page with a nonce, twice', async ({ page }) => {
  for (const _ of [1, 2]) {
    await page.goto('/nonce-static');
    await expect(page.locator('#t')).toHaveAttribute('data-ran', '1');
  }
});
