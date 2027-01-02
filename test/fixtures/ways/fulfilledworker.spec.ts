import { test } from '@playwright/test';

const way = process.env['WAY'] ?? '';

test('a worker script that the script answers by itself', async ({ page, context }) => {
  await context.route(`**/w/${way}/w.js`, (route) =>
    route.fulfill({ contentType: 'text/javascript', body: 'self.answered = true;' }),
  );
  await page.goto(`/w/${way}`);
  await page.waitForTimeout(1500);
});
