import { expect, type Page, test } from '@playwright/test';

async function signIn(page: Page): Promise<void> {
  await expect(async () => {
    await page.goto('/auth');
    const signup = page.locator('#signup-username');
    const signin = page.locator('#signin-username');
    await expect(signup.or(signin)).toBeVisible({ timeout: 10_000 });
    if (await signup.isVisible()) {
      await signup.fill('prover', { timeout: 10_000 });
      await page.fill('#signup-password', 'Prover-pass-1', { timeout: 10_000 });
    } else {
      await signin.fill('prover', { timeout: 10_000 });
      await page.fill('#signin-password', 'Prover-pass-1', { timeout: 10_000 });
    }
    await page.click('button[type=submit]', { timeout: 10_000 });
    await page.waitForURL((address) => !address.pathname.startsWith('/auth'), { timeout: 15_000 });
  }).toPass({ timeout: 90_000 });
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
