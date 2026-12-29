import { expect, type Page, test } from '@playwright/test';

async function signIn(page: Page): Promise<void> {
  await page.goto('/login/');
  await page.fill('#id_username', 'prover');
  await page.fill('#id_password', 'Prover-pass-1');
  await page.locator('form input[type=submit], form button[type=submit]').first().click();
  await expect(page).not.toHaveURL(/\/login/);
}

test('the sign-in page', async ({ page }) => {
  await page.goto('/login/');
  await expect(page.locator('#id_username')).toBeVisible();
});

test('sign in and see the bookmarks', async ({ page }) => {
  await signIn(page);
  await page.goto('/bookmarks');
  await expect(page).toHaveURL(/bookmarks/);
  await expect(page.locator('body')).toBeVisible();
});

test('the settings', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await expect(page).toHaveURL(/settings/);
  await expect(page.locator('form').first()).toBeVisible();
});
