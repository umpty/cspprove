import { expect, test } from '@playwright/test';

test('a script that mocks a picture and hands the page on', async ({ page }) => {
  await page.route('**/*.png', (route) => route.abort());
  await page.route('**/*', (route) => route.fallback());
  await page.goto('/silent');
  await expect(page.locator('#t')).toHaveText('silent');
});
