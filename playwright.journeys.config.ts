/**
 * The browser journeys: sign in, create a post, see it in the planner, edit it
 * and delete it, at phone width.
 *
 * Needs a local Supabase stack and a production build of the app made against
 * it. Playwright starts the built app itself. Nothing is skipped: a missing
 * setting, database or build fails the run.
 *
 *   NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and
 *   SUPABASE_SERVICE_ROLE_KEY from `supabase status`, then
 *   npm run build && npm run test:e2e
 */
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { defineConfig } from '@playwright/test';

import { assertLocalUrl } from './e2e/support/local-only';

const baseURL = assertLocalUrl('BASE_URL', process.env.BASE_URL ?? 'http://localhost:4010');
assertLocalUrl('NEXT_PUBLIC_SUPABASE_URL', process.env.NEXT_PUBLIC_SUPABASE_URL);
for (const name of ['NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
  if (!process.env[name]) throw new Error(`${name} is not set, so the browser journeys cannot run.`);
}

const guard = pathToFileURL(resolve('e2e/support/block-outside-network.mjs')).href;

export default defineConfig({
  testDir: './e2e/journeys',
  outputDir: './test-results/journeys',
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: 'list',
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    timezoneId: 'Europe/London',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node_modules/.bin/next start -p ${new URL(baseURL).port || '80'}`,
    url: `${baseURL}/login`,
    // Always our own server, so it always has the settings below.
    reuseExistingServer: false,
    timeout: 120_000,
    // Set values win over any .env file, so no real key is picked up.
    env: {
      NODE_OPTIONS: `--import ${guard}`,
      NEXT_PUBLIC_SITE_URL: baseURL,
      SKIP_ENV_VALIDATION: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      TOKEN_VAULT_KEY: randomBytes(32).toString('hex'),
      CRON_SECRET: randomBytes(32).toString('hex'),
      // Cloudflare's published test keys.
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
      TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA',
      OPENAI_API_KEY: '',
      RESEND_API_KEY: '',
      UPSTASH_QSTASH_TOKEN: '',
      AXIOM_TOKEN: '',
      STRIPE_SECRET_KEY: '',
    },
  },
});
