import { test } from '@playwright/test';

const way = process.env['WAY'] ?? '';

test('a script with a proxy of its own', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    proxy: { server: 'http://127.0.0.1:9' },
  });
  const page = await context.newPage();
  await page.goto(`/w/${way}/inner`);
  await page.waitForTimeout(1500);
  await context.close();
});
