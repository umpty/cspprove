import { expect, test } from '@playwright/test';

for (const language of ['en', 'nl']) {
  test.describe(language, () => {
    test('shows the heading', async ({ page }) => {
      await page.goto(language === 'en' ? '/img' : '/plain');
      await expect(page.locator('#t')).toBeVisible();
    });
  });
}
