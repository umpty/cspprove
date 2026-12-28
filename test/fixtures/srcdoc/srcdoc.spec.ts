import { expect, test } from '@playwright/test';

test('a frame with its own document', async ({ page }) => {
  await page.goto('/srcdoc');
  await expect(page.locator('#t')).toHaveText('srcdoc');
  await page.waitForLoadState('load');
});
