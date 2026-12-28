import { expect, test } from '@playwright/test';

test('picture of the cookie page', async ({ page }) => {
  await page.goto('/cookie');
  const cookie = String(await page.evaluate('document.cookie'));
  const width = Number(await page.evaluate("document.querySelector('img').naturalWidth"));
  expect(width, `cookie ${cookie} at ${page.url()}?token=SECRETTOKEN456`).toBeGreaterThan(0);
});
