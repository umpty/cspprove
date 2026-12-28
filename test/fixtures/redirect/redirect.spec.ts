import { expect, test } from '@playwright/test';

test('a page reached through a redirect', async ({ page }) => {
  await page.goto('/redir');
  await expect(page.locator('#t')).toHaveText('landed');
});
