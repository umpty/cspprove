import { expect, test } from '@playwright/test';

test('onclick handler runs', async ({ page }) => {
  await page.goto('/onclick');
  await page.click('#b');
  await expect(page.locator('#t')).toHaveAttribute('data-clicked', '1');
});
