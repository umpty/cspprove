import { expect, type Page, test } from '@playwright/test';

async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForURL(/\/auth/);
  if (page.url().includes('/signup')) {
    await page.fill('#signup-username', 'prover');
    await page.fill('#signup-password', 'Prover-pass-1');
  } else {
    await page.fill('#signin-username', 'prover');
    await page.fill('#signin-password', 'Prover-pass-1');
  }
  await page.click('button[type=submit]');
  await expect(page.getByRole('button', { name: 'New memo' })).toBeVisible();
}

test('sign in and see the home page', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('link', { name: 'Timeline' })).toBeVisible();
});

test('the timeline and the attachments', async ({ page }) => {
  await signIn(page);
  await page.getByRole('link', { name: 'Timeline' }).click();
  await expect(page).toHaveURL(/timeline/);
  await page.getByRole('link', { name: 'Attachments' }).click();
  await expect(page).toHaveURL(/attachment/);
});
