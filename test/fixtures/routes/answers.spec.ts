import { expect, test } from '@playwright/test';

test('a script that answers the page of the site itself', async ({ page }) => {
  await page.route('**/checkout', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1 id="t">checkout</h1>' }),
  );
  await page.goto('/checkout');
  await expect(page.locator('#t')).toHaveText('checkout');
});
