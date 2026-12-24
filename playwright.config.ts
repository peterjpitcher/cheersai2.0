/**
 * The link in bio page budget. Start the app yourself (see the spec's header).
 * The browser journeys have their own config: playwright.journeys.config.ts.
 */
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/tests/performance',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
  },
});
