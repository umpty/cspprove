import { expect, test } from '@playwright/test';

test('a page that raises thousands of refusals', async ({ page }) => {
  await page.goto('/flood');
  await expect(page.locator('#t')).toHaveText('flood');
});
