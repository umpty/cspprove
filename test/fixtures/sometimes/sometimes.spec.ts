import { expect, test } from '@playwright/test';

test('a page that needs a script on every third load', async ({ page }) => {
  await page.goto('/sometimes');
  await expect(page.locator('#t')).toHaveText('sometimes');
});
