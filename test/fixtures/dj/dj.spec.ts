import { expect, test } from '@playwright/test';

test('a redirect with an empty answer, as Django sends it', async ({ page }) => {
  await page.goto('/dj');
  await expect(page.locator('#t')).toHaveText('in');
});
