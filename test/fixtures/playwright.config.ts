import { defineConfig } from '@playwright/test';

export default defineConfig({ timeout: 120_000, expect: { timeout: 8_000 } });
