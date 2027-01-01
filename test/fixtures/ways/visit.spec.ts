import { test } from '@playwright/test';

for (const way of (process.env['WAY'] ?? '').split(',')) {
  test(way, async ({ page }) => {
    await page.goto(`/w/${way}`);
    await page.waitForTimeout(1500);
    if ((await page.locator('#go').count()) > 0) {
      await page.locator('#go').click();
      await page.waitForTimeout(1500);
    }
  });
}
