import { expect, type Page, test } from '@playwright/test';

async function signIn(page: Page): Promise<void> {
  await page.goto('/user/login');
  await page.fill('#user_name', 'prover');
  await page.fill('#password', 'Prover-pass-1');
  await page.locator('form button.primary, form button[type=submit]').first().click();
  await expect(page).not.toHaveURL(/user\/login/);
}

test('the front page', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toBeVisible();
  await page.goto('/explore/repos');
  await expect(page.locator('body')).toBeVisible();
});

test('sign in', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await expect(page.locator('body')).toBeVisible();
});

test('settings', async ({ page }) => {
  await signIn(page);
  await page.goto('/user/settings');
  await expect(page).toHaveURL(/user\/settings/);
  await expect(page.locator('form').first()).toBeVisible();
});

test('the form for a new repository', async ({ page }) => {
  await signIn(page);
  await page.goto('/repo/create');
  await expect(page).toHaveURL(/repo\/create/);
  await expect(page.locator('form').first()).toBeVisible();
});
