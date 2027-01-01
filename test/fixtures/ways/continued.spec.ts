import { test } from '@playwright/test';

const way = process.env['WAY'] ?? '';

test('a route of the script that lets the page through', async ({ page }) => {
  await page.route('**/*', (route) => route.continue());
  await page.goto(`/w/${way}/inner`);
  await page.waitForTimeout(1500);
});
