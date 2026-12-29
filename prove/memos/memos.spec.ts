import { expect, type Page, test } from '@playwright/test';

async function signIn(page: Page): Promise<void> {
  await page.goto('/auth');
  const signup = page.locator('#signup-username');
  const signin = page.locator('#signin-username');
  await expect(signup.or(signin)).toBeVisible();
  if (await signup.isVisible()) {
    await signup.fill('prover');
    await page.fill('#signup-password', 'Prover-pass-1');
  } else {
    await signin.fill('prover');
    await page.fill('#signin-password', 'Prover-pass-1');
  }
  await page.click('button[type=submit]');
  await page.waitForURL((address) => !address.pathname.startsWith('/auth'));
  await page.waitForLoadState('load');
}

test('sign in, and stay signed in after a reload', async ({ page }) => {
  await signIn(page);
  await page.reload();
  await page.waitForLoadState('load');
  await expect(page).not.toHaveURL(/\/auth/);
  await expect(page.locator('button').first()).toBeVisible();
});

test('the explore page', async ({ page }) => {
  await signIn(page);
  await page.goto('/explore');
  await page.waitForLoadState('load');
  await expect(page).not.toHaveURL(/\/auth/);
  await expect(page.locator('button').first()).toBeVisible();
});
