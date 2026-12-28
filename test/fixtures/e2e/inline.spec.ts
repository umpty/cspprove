import { expect, test } from '@playwright/test';

test('inline script runs', async ({ page }) => {
  await page.goto('/inline');
  await expect(page.locator('#t')).toHaveAttribute('data-ran', '1');
});
