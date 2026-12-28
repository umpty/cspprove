import { defineConfig } from '@playwright/test';

export default defineConfig({
  testMatch: ['home.spec.ts', 'shop.spec.ts', 'checkout.spec.ts'],
  timeout: 120_000,
  expect: { timeout: 20_000 },
});
