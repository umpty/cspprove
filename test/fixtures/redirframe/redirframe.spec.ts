import { expect, test } from '@playwright/test';

test('a frame that redirects, and the address read at once', async ({ page }) => {
  await page.goto('/redir');
  expect(page.url()).toContain('/landed');
  await page.goto('/redirframe');
  await expect(page.locator('#t')).toHaveText('redirframe');
  await page.waitForLoadState('load');
});
