import { test } from '@playwright/test';

const way = process.env['WAY'] ?? '';

test('a script that clears the routes', async ({ page, context }) => {
  await context.unrouteAll();
  await page.goto(`/w/${way}/inner`);
  await page.waitForTimeout(1500);
});
