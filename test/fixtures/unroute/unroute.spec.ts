import { expect, test } from '@playwright/test';

test('a script that clears the routes', async ({ page, context }) => {
  await page.goto('/plain');
  await context.unrouteAll();
  await page.goto('/img');
  await expect(page.locator('#t')).toHaveText('img');
  await page.waitForLoadState('load');
});
