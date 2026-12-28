import { test } from '@playwright/test';

test('a script that takes a minute', async ({ page }) => {
  await page.goto('/');
  await page.waitForTimeout(60_000);
});
