import { expect, test } from '@playwright/test';

test('home runs its script', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#t')).toHaveAttribute('data-app', '1');
});
