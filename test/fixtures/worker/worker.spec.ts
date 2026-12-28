import { expect, test } from '@playwright/test';

test('a worker from a blob', async ({ page }) => {
  await page.goto('/bw');
  await expect(page.locator('#t')).toHaveText('bw');
  await page.waitForLoadState('load');
});
