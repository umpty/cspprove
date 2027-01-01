import { test } from '@playwright/test';

const way = process.env['WAY'] ?? '';

test('a route of the script that hands on what the site answered', async ({ page }) => {
  await page.route(`**/w/${way}/inner`, async (route) =>
    route.fulfill({ response: await route.fetch() }),
  );
  await page.goto(`/w/${way}/inner`);
  await page.waitForTimeout(1500);
});
