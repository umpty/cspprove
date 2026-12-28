import { expect, test } from '@playwright/test';

test('a page with a policy of its own and one with a meta element', async ({ page }) => {
  await page.goto('/own-csp');
  await expect(page.locator('#t')).toHaveText('own');
  await page.goto('/meta-csp');
  await expect(page.locator('#t')).toHaveText('meta');
});
