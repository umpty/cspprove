import { expect, test } from '@playwright/test';

test('a script that answers the page of the site itself', async ({ page }) => {
  await page.route('**/checkout', (route) => route.continue());
  await page.goto('/checkout');
  await expect(page.locator('#t')).toHaveText('checkout');
});
