import { expect, test } from '@playwright/test';

test('rare page loads its script', async ({ page }) => {
  await page.goto('/rare');
  await expect(page.locator('#t')).toHaveAttribute('data-rare', '1');
});
