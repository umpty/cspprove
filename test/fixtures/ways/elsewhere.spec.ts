import { chromium, firefox, test, webkit } from '@playwright/test';

const way = process.env['WAY'] ?? '';
const types = { chromium, firefox, webkit };

test('a browser started elsewhere', async ({ browserName, baseURL }) => {
  const type = types[browserName];
  const server = await type.launchServer();
  const browser = await type.connect(server.wsEndpoint());
  const page = await browser.newPage(baseURL === undefined ? {} : { baseURL });
  await page.goto(`/w/${way}/inner`);
  await page.waitForTimeout(1500);
  await browser.close();
  await server.close();
});
