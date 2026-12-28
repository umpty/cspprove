import { expect, test } from '@playwright/test';

test('a link that opens a new tab', async ({ page }) => {
  await page.goto('/popup');
  const popup = page.waitForEvent('popup');
  await page.click('#a');
  const tab = await popup;
  await expect(tab.locator('#t')).toHaveText('landed');
});
