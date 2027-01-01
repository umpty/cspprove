import { test } from '@playwright/test';

const way = process.env['WAY'] ?? '';

test('a page that the script answers by itself', async ({ page }) => {
  const inner = await (await page.request.get(`/w/${way}/inner`)).text();
  await page.route(`**/w/${way}`, (route) =>
    route.fulfill({ contentType: 'text/html', body: inner }),
  );
  await page.goto(`/w/${way}`);
  await page.waitForTimeout(1500);
});
